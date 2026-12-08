/** An access-token or usage error does not by itself prove a revoked saved login. */
export function needsRelogin(error: string | null | undefined): boolean {
  if (!error) return false;
  return /refresh_token_(?:reused|expired)|\binvalid_grant\b|missing refresh token/i.test(error);
}

/** Use only messages emitted by the upstream token refresh and usage backends. */
export function formatUsageError(error: string): { title: string; message: string } {
  if (needsRelogin(error)) {
    return {
      title: "需要重新登录",
      message: "Switcher 无法续期此账号的登录凭据，请在 Switcher 中移除该账号后重新添加。其他应用的登录可能仍有效。",
    };
  }
  if (/\b429\b|too many requests/i.test(error)) {
    return {
      title: "请求过多，请稍后重试",
      message: "额度服务限制了请求频率，账号的登录凭据可能仍有效。",
    };
  }
  if (/failed to parse usage response/i.test(error)) {
    return {
      title: "额度数据格式已变化",
      message: "账号可能仍处于登录状态，Switcher 无法读取此次返回的额度数据。",
    };
  }
  if (/error sending request|operation timed out|connection refused|dns error|token refresh returned an invalid or expired id_token|refresh response did not include id_token|failed to parse token refresh response|\b401\b/i.test(error)) {
    return {
      title: "额度查询失败",
      message: "此次请求失败，账号的登录凭据可能仍有效。请先重试，再决定是否重新登录。",
    };
  }
  return { title: "无法读取额度", message: error };
}
