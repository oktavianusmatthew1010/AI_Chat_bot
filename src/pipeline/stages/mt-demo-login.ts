export function supportsMtDemoScreenshot(market: string, company?: string | null): boolean {
  return /^(?:JAVA|JAVAFX)$/i.test(market)
    || (market === 'PH' && /^(?:rrfx1?|javafx)$/i.test(company ?? ''));
}

export function readMtDemoLogin(description: string): { loginId: string; invalidAccount: boolean } | null {
  const login = description.match(/^MetaTrader Login ID:[ \t]*(\d{4,20})[ \t]*$/im)?.[1];
  if (!login || !/^MetaTrader Server:[ \t]*MetaQuotes-Demo[ \t]*$/im.test(description)) return null;
  return { loginId: login, invalidAccount: /^MetaTrader Login Status:[ \t]*Invalid account[ \t]*$/im.test(description) };
}

export function mtDemoLoginReply(login: NonNullable<ReturnType<typeof readMtDemoLogin>>, lang: string): string {
  if (lang === 'en') {
    return `The screenshot shows Login ID ${login.loginId} on the MetaQuotes-Demo server, so this is a demo account.${login.invalidAccount ? ' The journal shows “Invalid account”, which means the login attempt failed.' : ''}`;
  }
  return `Dari screenshot, Login ID yang terlihat adalah ${login.loginId} dan servernya MetaQuotes-Demo. Ini adalah akun demo.${login.invalidAccount ? ' Pada Journal terlihat pesan “Invalid account”, sehingga percobaan login belum berhasil.' : ''}`;
}
