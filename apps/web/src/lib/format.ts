const dateFormat = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'Asia/Tokyo',
});

const dateTimeFormat = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Tokyo',
});

const toDate = (value: Date | string | null | undefined): Date | null =>
  value ? (value instanceof Date ? value : new Date(value)) : null;

export const formatDate = (value: Date | string | null | undefined): string => {
  const d = toDate(value);
  return d ? dateFormat.format(d) : '';
};

export const formatDateTime = (value: Date | string | null | undefined): string => {
  const d = toDate(value);
  return d ? dateTimeFormat.format(d) : '';
};

export const isoDate = (value: Date | string | null | undefined): string | undefined =>
  toDate(value)?.toISOString();
