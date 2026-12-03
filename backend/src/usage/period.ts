/** Budgets run on calendar months in UTC: a month starts at 00:00 UTC on the 1st. */
export const monthStart = (d: Date = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
export const nextMonthStart = (d: Date = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
