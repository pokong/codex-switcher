import { useEffect, useState } from "react";

function formatLocalTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(":");
  return `${day} ${time}`;
}

function formatElapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  if (seconds === 0) return "刚刚";
  if (seconds < 60) return `${seconds} 秒前`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)} 小时前`;
  return `${Math.floor(seconds / 86_400)} 天前`;
}

export function RefreshTimestamp({ updatedAt }: { updatedAt: number }) {
  const [now, setNow] = useState(Date.now);
  const date = new Date(updatedAt);
  const hasValidDate = Number.isFinite(date.getTime());

  useEffect(() => {
    if (!hasValidDate) return;
    const updateClock = () => setNow(Date.now());
    updateClock();
    const interval = window.setInterval(updateClock, 1_000);
    return () => window.clearInterval(interval);
  }, [hasValidDate, updatedAt]);

  if (!hasValidDate) return "未记录刷新时间";

  return (
    <>
      <time dateTime={date.toISOString()}>{formatLocalTime(date)}</time>
      {" · "}
      {formatElapsed(now - updatedAt)}
    </>
  );
}
