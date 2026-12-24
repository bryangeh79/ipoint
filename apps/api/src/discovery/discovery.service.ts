import { Inject, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { MarketService } from '../market/market.service.js';
import { MarketError } from '../market/market.types.js';
import { STORE_OFFERS_SQL } from '../merchant/store-offers.js';
import type {
  MerchantListQuery,
  MerchantNearbyQuery,
} from './discovery.dto.js';
import {
  discoveryInvalidParameterError,
  discoveryMarketDisabledError,
  discoveryMarketNotConfiguredError,
  discoveryMerchantNotFoundError,
  discoveryRadiusTooLargeError,
} from './discovery.errors.js';
import {
  OpenNowStatus,
  type CategoryResponse,
  type MerchantCategorySummary,
  type MerchantDetailResponse,
  type MerchantListItemResponse,
  type PaginatedResponse,
  type PublicMerchantPackage,
  type SortOption,
} from './discovery.types.js';
import { readStoreRewardRates } from './store-reward-rates.js';

/** A little under the shortest degree, so a search area is never too small. */
const MIN_KM_PER_DEGREE = 110;
const EARTH_DIAMETER_KM = 12742;

/** Stores `b` that members may see, if they also sell something. */
const VISIBLE_STORE_SQL = `b.status = 'ACTIVE'
        and b.is_publicly_visible = true`;

/** Where members can visit store `b`; nowhere if it only sells online. */
const VISIT_POINT_SQL = '(case when b.is_offline then b.coordinates end)';

interface CurrentMarketContext {
  id: string;
  timezone: string;
  currencyCode: string;
}

interface DiscoveryRow extends QueryResultRow {
  branch_id: string;
  merchant_id: string;
  display_name: string;
  branch_name: string;
  category: MerchantCategorySummary | null;
  categories: MerchantCategorySummary[];
  is_online: boolean;
  is_offline: boolean;
  distance: number | null;
  packages: PublicMerchantPackage[];
  logo_url: string | null;
  banner_url: string | null;
  about_us: string | null;
  address: unknown;
  business_hours: unknown;
  phone: string | null;
  whatsapp: string | null;
  website: string | null;
  social_links: unknown;
  gallery: Array<{ url: string; position: number }>;
  storefront?: MerchantDetailResponse['storefront'];
  storefront_thumbnail_id?: string | null;
  longitude: number | null;
  latitude: number | null;
}

/** Business hours as the merchant profile saves them. */
interface WeeklyInterval {
  opens: string;
  closes: string;
}

type WeeklySchedule = Partial<Record<string, WeeklyInterval[]>>;

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

type Weekday = (typeof WEEKDAYS)[number];

function isTime(value: unknown): value is string {
  return (
    typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)
  );
}

/** A single period from midnight to midnight is the whole day (D-101). */
function isOpenAllDay(intervals: WeeklyInterval[]): boolean {
  return (
    intervals.length === 1 &&
    intervals[0]?.opens === '00:00' &&
    intervals[0].closes === '00:00'
  );
}

function minutesFromTime(value: string): number {
  const [hours = '0', minutes = '0'] = value.split(':');
  return Number(hours) * 60 + Number(minutes);
}

@Injectable()
export class DiscoveryService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(MarketService) private readonly marketService: MarketService,
  ) {}

  async resolveCurrentMarket(accountId: string): Promise<CurrentMarketContext> {
    let marketId: string;
    try {
      const memberMarket = await this.marketService.getMarket(accountId);
      marketId = memberMarket.currentMarket.id;
    } catch (error) {
      if (error instanceof MarketError) {
        if (
          error.code === 'MARKET_NOT_ACTIVE' ||
          error.code === 'MARKET_NOT_ENABLED'
        ) {
          throw discoveryMarketDisabledError();
        }
        throw discoveryMarketNotConfiguredError();
      }
      throw error;
    }

    if (!marketId) throw discoveryMarketNotConfiguredError();
    const result = await this.database.pool.query<{
      status: string;
      timezone: string;
      currency_code: string;
    }>(
      `select status, timezone, currency_code
         from markets
        where id = $1`,
      [marketId],
    );
    const market = result.rows[0];
    if (!market) throw discoveryMarketNotConfiguredError();
    if (market.status !== 'ACTIVE') throw discoveryMarketDisabledError();
    return {
      id: marketId,
      timezone: market.timezone,
      currencyCode: market.currency_code,
    };
  }

  async listMerchants(
    accountId: string,
    filters: MerchantListQuery,
  ): Promise<PaginatedResponse<MerchantListItemResponse>> {
    this.validateCoordinatesAndRadius(filters);
    const market = await this.resolveCurrentMarket(accountId);
    const rows = await this.queryMerchants(market.id, filters);
    const withOpenStatus = rows.map((row) => ({
      row,
      openNow: this.isOpenNow(row.business_hours, market.timezone),
    }));
    const filtered = withOpenStatus.filter(({ openNow }) => {
      if (filters.openNow === undefined) return true;
      return filters.openNow
        ? openNow === OpenNowStatus.OPEN
        : openNow === OpenNowStatus.CLOSED;
    });
    const page = this.paginate(filtered, filters.page, filters.pageSize);
    const rates = await readStoreRewardRates(
      this.database.db,
      page.items.map(({ row }) => row.branch_id),
    );
    return {
      ...page,
      items: page.items.map(({ row, openNow }) =>
        this.toListResponse(row, openNow, rates),
      ),
    };
  }

  async getMerchant(
    accountId: string,
    merchantBranchId: string,
  ): Promise<MerchantDetailResponse> {
    const market = await this.resolveCurrentMarket(accountId);
    const rows = await this.queryMerchants(market.id, {}, merchantBranchId);
    const row = rows[0];
    if (!row) throw discoveryMerchantNotFoundError();
    const openNow = this.isOpenNow(row.business_hours, market.timezone);
    const rates = await readStoreRewardRates(this.database.db, [row.branch_id]);
    return {
      ...this.toListResponse(row, openNow, rates),
      currencyCode: market.currencyCode,
      categories: row.categories,
      logoUrl: row.logo_url,
      bannerUrl: row.banner_url,
      aboutUs: row.about_us,
      address: row.address,
      businessHours: row.business_hours,
      today: this.marketClock(market.timezone)?.weekday ?? null,
      phone: row.phone,
      whatsapp: row.whatsapp,
      website: row.website,
      socialLinks: row.social_links,
      gallery: row.gallery,
      ...(row.storefront?.length ? { storefront: row.storefront } : {}),
      coordinates:
        row.latitude === null || row.longitude === null
          ? null
          : { latitude: row.latitude, longitude: row.longitude },
    };
  }

  async getCategories(accountId: string): Promise<CategoryResponse[]> {
    const market = await this.resolveCurrentMarket(accountId);
    const result = await this.database.pool.query<CategoryResponse>(
      `select c.id, c.code, c.name, c.sort_order as "sortOrder"
         from merchant_categories c
        where c.market_id = $1
          and c.is_active = true
          and exists (
            select 1
              from merchant_branch_categories bc
              join merchant_branches b on b.id = bc.merchant_branch_id
              join merchant_profiles mp on mp.merchant_branch_id = b.id
             where bc.category_id = c.id
               and ${VISIBLE_STORE_SQL}
               and exists (${STORE_OFFERS_SQL})
          )
        order by c.sort_order, lower(c.name), c.id`,
      [market.id],
    );
    return result.rows;
  }

  async getStorefrontImage(accountId: string, id: string) {
    const market = await this.resolveCurrentMarket(accountId);
    const result = await this.database.pool.query<{
      image_type: string;
      image_bytes: Buffer;
    }>(
      `SELECT v.image_type, v.image_bytes FROM merchant_storefront_versions v
       JOIN merchant_branches b ON b.id = v.branch_id
       WHERE v.id = $1 AND b.market_id = $2 AND b.is_publicly_visible AND b.status = 'ACTIVE'
         AND v.status = 'PUBLISHED' AND (v.expires_at IS NULL OR v.expires_at > now())`,
      [id, market.id],
    );
    const image = result.rows[0];
    if (!image) throw discoveryMerchantNotFoundError();
    return {
      type: image.image_type,
      base64: image.image_bytes.toString('base64'),
    };
  }

  async findNearby(
    accountId: string,
    latitude: number,
    longitude: number,
    radius: number,
    filters: Pick<MerchantNearbyQuery, 'page' | 'pageSize' | 'category'>,
  ): Promise<PaginatedResponse<MerchantListItemResponse>> {
    if (radius > 50) throw discoveryRadiusTooLargeError();
    const listFilters: MerchantListQuery = {
      page: filters.page,
      pageSize: filters.pageSize,
      category: filters.category,
      latitude,
      longitude,
      radius,
      sort: 'distance',
    };
    return this.listMerchants(accountId, listFilters);
  }

  isOpenNow(businessHours: unknown, marketTimezone: string): OpenNowStatus {
    if (
      !businessHours ||
      typeof businessHours !== 'object' ||
      Array.isArray(businessHours)
    ) {
      return OpenNowStatus.UNKNOWN;
    }

    const schedule = businessHours as WeeklySchedule;
    const hasSchedule = Object.values(schedule).some(Array.isArray);
    if (!hasSchedule) return OpenNowStatus.UNKNOWN;

    const clock = this.marketClock(marketTimezone);
    if (!clock) return OpenNowStatus.UNKNOWN;
    const { weekday, minutes: currentMinutes } = clock;
    const previousDay = WEEKDAYS[(WEEKDAYS.indexOf(weekday) + 6) % 7];
    const todayIntervals = schedule[weekday] ?? [];
    const previousIntervals = schedule[previousDay ?? ''] ?? [];
    if (!Array.isArray(todayIntervals) || !Array.isArray(previousIntervals)) {
      return OpenNowStatus.UNKNOWN;
    }

    if (isOpenAllDay(todayIntervals)) return OpenNowStatus.OPEN;

    const validInterval = (interval: WeeklyInterval): boolean =>
      isTime(interval?.opens) &&
      isTime(interval?.closes) &&
      // Any other period with equal times is unclear.
      interval.opens !== interval.closes;
    if (
      !todayIntervals.every(validInterval) ||
      // A whole day ends at midnight, so it does not reach into today.
      !(
        isOpenAllDay(previousIntervals) ||
        previousIntervals.every(validInterval)
      )
    ) {
      return OpenNowStatus.UNKNOWN;
    }

    const openToday = todayIntervals.some((interval) => {
      const open = minutesFromTime(interval.opens);
      const close = minutesFromTime(interval.closes);
      return currentMinutes >= open && (close < open || currentMinutes < close);
    });
    const openFromPreviousDay = previousIntervals.some((interval) => {
      const open = minutesFromTime(interval.opens);
      const close = minutesFromTime(interval.closes);
      return close < open && currentMinutes < close;
    });

    return openToday || openFromPreviousDay
      ? OpenNowStatus.OPEN
      : OpenNowStatus.CLOSED;
  }

  /** The weekday and time of day where the market is. */
  private marketClock(
    timezone: string,
  ): { weekday: Weekday; minutes: number } | null {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        weekday: 'long',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(new Date());
      const read = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((part) => part.type === type)?.value ?? '';
      const name = read('weekday').toLowerCase();
      const weekday = WEEKDAYS.find((day) => day === name);
      const minutes = minutesFromTime(`${read('hour')}:${read('minute')}`);
      return weekday && Number.isFinite(minutes) ? { weekday, minutes } : null;
    } catch {
      return null;
    }
  }

  private validateCoordinatesAndRadius(filters: MerchantListQuery): void {
    const latitude = filters.latitude;
    const longitude = filters.longitude;
    if ((latitude === undefined) !== (longitude === undefined)) {
      throw discoveryInvalidParameterError(
        'Latitude and longitude must be provided together.',
      );
    }
    if (
      latitude !== undefined &&
      (latitude < -90 || latitude > 90 || !Number.isFinite(latitude))
    ) {
      throw discoveryInvalidParameterError('Latitude is out of range.');
    }
    if (
      longitude !== undefined &&
      (longitude < -180 || longitude > 180 || !Number.isFinite(longitude))
    ) {
      throw discoveryInvalidParameterError('Longitude is out of range.');
    }
    if (filters.radius !== undefined) {
      if (filters.radius > 50) throw discoveryRadiusTooLargeError();
      if (filters.radius <= 0 || latitude === undefined) {
        throw discoveryInvalidParameterError(
          'A positive radius requires coordinates.',
        );
      }
    }
    if (filters.sort === 'distance' && latitude === undefined) {
      throw discoveryInvalidParameterError(
        'Coordinates are required for distance sorting.',
      );
    }
  }

  private async queryMerchants(
    marketId: string,
    filters: Partial<MerchantListQuery>,
    merchantId?: string,
  ): Promise<DiscoveryRow[]> {
    const values: unknown[] = [marketId];
    const addValue = (value: unknown): string => {
      values.push(value);
      return `$${values.length}`;
    };
    const conditions = ['b.market_id = $1', VISIBLE_STORE_SQL];

    if (merchantId) {
      const ref = addValue(merchantId);
      conditions.push(`(b.merchant_id = ${ref} or b.id::text = ${ref})`);
    }
    if (filters.category) {
      const ref = addValue(filters.category);
      conditions.push(`exists (
        select 1
          from merchant_branch_categories fbc
          join merchant_categories fc
            on fc.id = fbc.category_id
           and fc.market_id = fbc.market_id
         where fbc.merchant_branch_id = b.id
           and fbc.market_id = b.market_id
           and fc.is_active = true
           and (lower(fc.code) = lower(${ref}) or fc.id::text = ${ref})
      )`);
    }
    if (filters.merchantType === 'ONLINE') {
      conditions.push('b.is_online = true and b.is_offline = false');
    } else if (filters.merchantType === 'OFFLINE') {
      conditions.push('b.is_online = false and b.is_offline = true');
    } else if (filters.merchantType === 'HYBRID') {
      conditions.push('b.is_online = true and b.is_offline = true');
    }
    if (filters.isOnline !== undefined) {
      conditions.push(`b.is_online = ${addValue(filters.isOnline)}`);
    }
    if (filters.isOffline !== undefined) {
      conditions.push(`b.is_offline = ${addValue(filters.isOffline)}`);
    }
    if (filters.city) {
      conditions.push(
        `lower(coalesce(mp.address ->> 'city', '')) = lower(${addValue(filters.city)})`,
      );
    }
    if (filters.region) {
      conditions.push(
        `lower(coalesce(mp.address ->> 'region', '')) = lower(${addValue(filters.region)})`,
      );
    }

    let queryRef: string | undefined;
    if (filters.query) {
      queryRef = addValue(filters.query);
      conditions.push(`(
        b.name % ${queryRef}
        or mg.name % ${queryRef}
        or coalesce(mp.about_us, '') % ${queryRef}
        or b.name ilike '%' || ${queryRef} || '%'
        or mg.name ilike '%' || ${queryRef} || '%'
        or coalesce(mp.about_us, '') ilike '%' || ${queryRef} || '%'
      )`);
    }

    let distanceExpression: string | undefined;
    if (filters.longitude !== undefined && filters.latitude !== undefined) {
      const longitude = `${addValue(filters.longitude)}::double precision`;
      const latitude = `${addValue(filters.latitude)}::double precision`;
      distanceExpression = this.distanceSql(longitude, latitude);
      if (filters.radius !== undefined) {
        const north = filters.radius / MIN_KM_PER_DEGREE;
        const farthest = Math.min(Math.abs(filters.latitude) + north, 89);
        const east = north / Math.cos((farthest * Math.PI) / 180);
        // The box can use the location index; the distance is then exact.
        conditions.push(
          'b.is_offline = true',
          `b.coordinates <@ box(
            point(${longitude} - ${addValue(east)}::double precision, ${latitude} - ${addValue(north)}::double precision),
            point(${longitude} + ${addValue(east)}::double precision, ${latitude} + ${addValue(north)}::double precision))`,
          `${distanceExpression} <= ${addValue(filters.radius)}::double precision`,
        );
      }
    }

    const orderBy = this.orderBySql(
      filters.sort ?? 'relevance',
      queryRef,
      distanceExpression,
    );

    const result = await this.database.pool.query<DiscoveryRow>(
      `select
         b.id as branch_id,
         b.merchant_id,
         mg.name as display_name,
         b.name as branch_name,
         primary_category.category,
         coalesce(all_categories.categories, '[]'::jsonb) as categories,
         b.is_online,
         b.is_offline,
         ${distanceExpression ? `round((${distanceExpression})::numeric, 3)::double precision` : 'null::double precision'} as distance,
         packages.packages,
         mp.logo_url,
         mp.banner_url,
         mp.about_us,
         mp.address,
         mp.business_hours,
         mp.phone,
         mp.whatsapp,
         mp.website,
         mp.social_links,
         coalesce(gallery.gallery, '[]'::jsonb) as gallery,
         storefront.items as storefront,
         (select item.id from merchant_storefront_versions item
           where item.branch_id = b.id and item.status = 'PUBLISHED' and item.kind IN ('AVATAR', 'BANNER')
           order by (item.kind = 'AVATAR') desc limit 1) as storefront_thumbnail_id,
         ${VISIT_POINT_SQL}[0] as longitude,
         ${VISIT_POINT_SQL}[1] as latitude
       from merchant_branches b
       join merchant_groups mg on mg.id = b.merchant_group_id
       join merchant_profiles mp on mp.merchant_branch_id = b.id
       join lateral (
         -- A special fee is private, so it makes a store visible but is not shown.
         select coalesce(jsonb_agg(
                  jsonb_build_object(
                    'code', offer.code,
                    'name', offer.name,
                    'description', offer.description,
                    'rate', offer.rate::text,
                    'isDefault', offer.is_default
                  )
                  order by offer.is_default desc, offer.name, offer.id
                ) filter (where offer.code is not null), '[]'::jsonb) as packages
           from (${STORE_OFFERS_SQL}) offer
         having count(*) > 0
       ) packages on true
       left join lateral (
         select jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name) as category
           from merchant_branch_categories bc
           join merchant_categories c
             on c.id = bc.category_id
            and c.market_id = bc.market_id
          where bc.merchant_branch_id = b.id
            and bc.market_id = b.market_id
            and c.is_active = true
          order by bc.is_primary desc, c.sort_order, lower(c.name), c.id
          limit 1
       ) primary_category on true
       left join lateral (
         select jsonb_agg(
                  jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name)
                  order by bc.is_primary desc, c.sort_order, lower(c.name), c.id
                ) as categories
           from merchant_branch_categories bc
           join merchant_categories c
             on c.id = bc.category_id
            and c.market_id = bc.market_id
          where bc.merchant_branch_id = b.id
            and bc.market_id = b.market_id
            and c.is_active = true
       ) all_categories on true
       left join lateral (
         select jsonb_agg(
                  jsonb_build_object('url', g.media_url, 'position', g.position)
                  order by g.position, g.id
                ) as gallery
           from merchant_profile_gallery_entries g
          where g.merchant_profile_id = mp.id
       ) gallery on true
       left join lateral (
         select jsonb_agg(jsonb_build_object(
           'id', item.id, 'kind', item.kind, 'title', item.title, 'description', item.description,
           'referencePrice', item.reference_price::text, 'expiresAt', item.expires_at
         ) order by item.position, item.created_at desc) as items
         from merchant_storefront_versions item
         where item.branch_id = b.id and item.status = 'PUBLISHED'
           and (item.expires_at is null or item.expires_at > now())
       ) storefront on ${merchantId ? 'true' : 'false'}
      where ${conditions.join('\n        and ')}
      order by ${orderBy}`,
      values,
    );
    return result.rows;
  }

  /** Kilometres over the earth's surface to a store that can be visited. */
  private distanceSql(longitude: string, latitude: string): string {
    const storeLongitude = `${VISIT_POINT_SQL}[0]`;
    const storeLatitude = `${VISIT_POINT_SQL}[1]`;
    return `${EARTH_DIAMETER_KM} * asin(least(1, sqrt(
      sin(radians(${storeLatitude} - ${latitude}) / 2) ^ 2
      + cos(radians(${latitude})) * cos(radians(${storeLatitude}))
        * sin(radians(${storeLongitude} - ${longitude}) / 2) ^ 2)))`;
  }

  private orderBySql(
    sort: SortOption,
    queryRef?: string,
    distanceExpression?: string,
  ): string {
    if (sort === 'distance' && distanceExpression) {
      return `${distanceExpression}, lower(b.name), b.id`;
    }
    if (sort === 'newest') {
      return 'b.created_at desc, lower(b.name), b.id';
    }
    if (sort === 'recently-listed') {
      return 'coalesce(b.first_listed_at, b.created_at) desc, lower(b.name), b.id';
    }
    if (sort === 'name') {
      return 'lower(b.name), b.id';
    }
    if (queryRef) {
      return `greatest(similarity(b.name, ${queryRef}), similarity(mg.name, ${queryRef}), similarity(coalesce(mp.about_us, ''), ${queryRef})) desc, lower(b.name), b.id`;
    }
    return 'b.display_order, lower(b.name), b.id';
  }

  private toListResponse(
    row: DiscoveryRow,
    openNow: OpenNowStatus,
    rates: Map<string, string>,
  ): MerchantListItemResponse {
    return {
      merchantId: row.merchant_id,
      displayName: row.display_name,
      branchName: row.branch_name,
      category: row.category,
      isOnline: row.is_online,
      isOffline: row.is_offline,
      thumbnailUrl:
        row.banner_url || row.gallery[0]?.url || row.logo_url || null,
      ...(row.storefront_thumbnail_id
        ? { storefrontThumbnailId: row.storefront_thumbnail_id }
        : {}),
      dailyRewardRate: rates.get(row.branch_id) ?? null,
      ...(row.distance === null ? {} : { distance: row.distance }),
      openNow,
      packages: row.packages,
    };
  }

  private paginate<T>(
    items: T[],
    page: number,
    pageSize: number,
  ): PaginatedResponse<T> {
    const total = items.length;
    const offset = (page - 1) * pageSize;
    return {
      items: items.slice(offset, offset + pageSize),
      total,
      page,
      pageSize,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
    };
  }
}
