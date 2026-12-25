function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

/**
 * 把 Date 格式化为本地时区 ISO8601 字符串（YYYY-MM-DDTHH:mm:ss）。
 * 不使用 toISOString()，避免 UTC 后缀。
 */
export function formatLocalIso(date: Date): string {
  const year = pad(date.getFullYear(), 4)
  const month = pad(date.getMonth() + 1)
  const day = pad(date.getDate())
  const hour = pad(date.getHours())
  const minute = pad(date.getMinutes())
  const second = pad(date.getSeconds())

  return `${year}-${month}-${day}T${hour}:${minute}:${second}`
}
