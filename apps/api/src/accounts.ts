/** Another admin who can still act. `?n` is the user who would stop being one. */
export const otherActiveAdmin = (n: number): string =>
  `SELECT 1 FROM users other WHERE other.platform_role = 'admin' AND other.suspended_at IS NULL AND other.id != ?${n}`;
