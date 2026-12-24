-- Registration replays used to keep the emailed code readable (D-103).
-- Nothing removes these rows on expiry, so all of them go. The API no longer
-- stores the code; a request repeated from before this change starts afresh.
DELETE FROM auth_idempotency_keys
WHERE scope = 'member.registration.initiate'
  AND response ? 'code';
