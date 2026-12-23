-- Store details that members search by (D-099): category, way of selling and map
-- location. The approved values stay in the existing merchant_branches columns
-- and merchant_branch_categories; this table holds what the merchant asked for.
CREATE TABLE merchant_store_detail_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_branch_id uuid NOT NULL,
  market_id uuid NOT NULL,
  category_id uuid NOT NULL,
  is_online boolean NOT NULL,
  is_offline boolean NOT NULL,
  coordinates point,
  status text NOT NULL DEFAULT 'PENDING',
  review_note text,
  submitted_by_account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  reviewed_by_admin_user_id uuid REFERENCES admin_users(id) ON DELETE RESTRICT,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  reviewed_at timestamptz(6),
  CONSTRAINT merchant_store_detail_requests_branch_market_fk
    FOREIGN KEY (merchant_branch_id, market_id)
    REFERENCES merchant_branches(id, market_id) ON DELETE RESTRICT,
  CONSTRAINT merchant_store_detail_requests_category_market_fk
    FOREIGN KEY (category_id, market_id)
    REFERENCES merchant_categories(id, market_id) ON DELETE RESTRICT,
  CONSTRAINT merchant_store_detail_requests_status_check
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  CONSTRAINT merchant_store_detail_requests_mode_check
    CHECK (is_online OR is_offline),
  -- A store that sells in person has a location; one that does not has none.
  CONSTRAINT merchant_store_detail_requests_location_check
    CHECK (is_offline = (coordinates IS NOT NULL)),
  CONSTRAINT merchant_store_detail_requests_coordinates_check CHECK (
    coordinates IS NULL
    OR (
      coordinates[0] BETWEEN -180 AND 180
      AND coordinates[1] BETWEEN -90 AND 90
    )
  ),
  CONSTRAINT merchant_store_detail_requests_review_check CHECK (
    (status = 'PENDING') = (reviewed_at IS NULL)
    AND (status = 'PENDING') = (reviewed_by_admin_user_id IS NULL)
    AND (status <> 'REJECTED' OR btrim(coalesce(review_note, '')) <> '')
  )
);

CREATE UNIQUE INDEX merchant_store_detail_requests_pending_unique
  ON merchant_store_detail_requests (merchant_branch_id)
  WHERE status = 'PENDING';
CREATE INDEX merchant_store_detail_requests_branch_idx
  ON merchant_store_detail_requests (merchant_branch_id, created_at DESC);
CREATE INDEX merchant_store_detail_requests_queue_idx
  ON merchant_store_detail_requests (market_id, created_at, id)
  WHERE status = 'PENDING';

-- Every market offers the primary industries of the merchant application
-- (merchantIndustries in @ipoint/types; a test keeps the two lists equal).
CREATE FUNCTION add_merchant_categories(target_market_id uuid)
RETURNS void
LANGUAGE sql
AS $$
  INSERT INTO merchant_categories (market_id, code, name, sort_order)
  SELECT target_market_id, industry.code, industry.name, industry.sort_order
  FROM (VALUES
    ('food-drink', 'Food and Beverage', 10),
    ('grocery-fresh', 'Supermarkets, Convenience and Fresh Food', 20),
    ('fashion-accessories', 'Fashion, Footwear and Accessories', 30),
    ('beauty-retail', 'Beauty, Skincare and Fragrance Retail', 40),
    ('personal-care', 'Beauty, Hair and Personal Care Services', 50),
    ('healthcare', 'Healthcare, Dental and Pharmacy', 60),
    ('sports-fitness', 'Sports, Fitness and Outdoors', 70),
    ('electronics-telecom', 'Electronics, Appliances and Telecom', 80),
    ('home-hardware', 'Home, Furniture and Hardware', 90),
    ('home-services', 'Renovation, Repairs and Home Services', 100),
    ('automotive', 'Automotive and Vehicle Services', 110),
    ('transport-logistics', 'Transport, Car Rental and Logistics', 120),
    ('travel-accommodation', 'Travel and Accommodation', 130),
    ('entertainment-family', 'Entertainment, Leisure and Family', 140),
    ('education-training', 'Education and Training', 150),
    ('baby-children', 'Maternity, Baby and Children’s Goods', 160),
    ('pets', 'Pet Supplies and Services', 170),
    ('jewellery-luxury', 'Jewellery, Watches and Luxury Goods', 180),
    ('books-gifts', 'Books, Stationery, Flowers and Gifts', 190),
    ('events-photography', 'Photography, Weddings and Events', 200),
    ('property', 'Real Estate and Property Services', 210),
    ('professional-business', 'Professional and Business Services', 220),
    ('finance-insurance', 'Finance and Insurance', 230),
    ('wholesale-industry-agriculture', 'Wholesale, Manufacturing and Agriculture', 240),
    ('other', 'Other', 250)
  ) AS industry(code, name, sort_order)
  ON CONFLICT (market_id, code) DO NOTHING;
$$;

CREATE FUNCTION add_merchant_categories_to_new_market()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM add_merchant_categories(NEW.id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER markets_add_merchant_categories
  AFTER INSERT ON markets
  FOR EACH ROW EXECUTE FUNCTION add_merchant_categories_to_new_market();

SELECT add_merchant_categories(id) FROM markets;
