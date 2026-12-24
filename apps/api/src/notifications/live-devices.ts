/** Join conditions for `push_devices d`: a signed-out, expired or disabled customer never receives a push. */
export const livePushDevice = `d.status='active' AND EXISTS(SELECT 1 FROM auth_sessions s
  JOIN accounts owner ON owner.id=s.account_id AND owner.disabled_at IS NULL
  JOIN account_roles r ON r.account_id=s.account_id AND r.role='customer'
  WHERE s.id=d.session_id AND s.account_id=d.account_id AND s.role='customer'
    AND s.revoked_at IS NULL AND s.expires_at>now())`;
