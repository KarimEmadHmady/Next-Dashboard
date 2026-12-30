/** Days and hours in reports follow the business clock, while storage stays UTC. */
export const businessTimezone = () => process.env.BUSINESS_TIMEZONE || 'Africa/Cairo';

const formatters = new Map();
const parts = (date) => {
  const timeZone = businessTimezone();
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }));
  }
  return Object.fromEntries(
    formatters.get(timeZone).formatToParts(new Date(date)).map((p) => [p.type, p.value])
  );
};

/** 'YYYY-MM-DD' */
export const localDay = (date) => {
  const p = parts(date);
  return `${p.year}-${p.month}-${p.day}`;
};

/** 0-23 */
export const localHour = (date) => Number(parts(date).hour);
