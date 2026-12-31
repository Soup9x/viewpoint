export const bytes = (n: number) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n < 10 && i > 1 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
};
export const percent = (n: number) => `${Math.round(n)}%`;
export const when = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const exactly = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const lasting = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'Just started';
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${plural(hours, 'hour')}${minutes % 60 && hours < 10 ? ` ${minutes % 60} min` : ''}`;
  return plural(Math.floor(hours / 24), 'day');
};
