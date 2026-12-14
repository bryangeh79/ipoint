import { sql } from 'drizzle-orm';

// Use the UTC creation day, as before, even for delayed source events.
// The SQL expression runs inside the insert. The canonical economic key
// remains independent of this human-readable reference.
export function commissionReference(prefix: 'COM' | 'ADJ', createdAt: Date) {
  const utcDay = createdAt.toISOString().slice(0, 10);
  return sql<string>`next_commission_reference(${prefix}, ${utcDay}::date)`;
}
