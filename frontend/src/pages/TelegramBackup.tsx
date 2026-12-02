import React, { useEffect, useState } from "react";
import { Button, Card, Input, LoadingRegion, Skeleton } from "../components/ui";
import { api, type TelegramBackupSettings } from "../lib/api";
import { useToast } from "../lib/toast";

const tehranDate = new Intl.DateTimeFormat("fa-IR", {
  timeZone: "Asia/Tehran",
  dateStyle: "medium",
  timeStyle: "short",
});

export default function TelegramBackup() {
  const toast = useToast();
  const [settings, setSettings] = useState<TelegramBackupSettings | null>(null);
  const [chatId, setChatId] = useState("");
  const [botToken, setBotToken] = useState("");
  const [sendTime, setSendTime] = useState("01:00");
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"save" | "send" | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    api.getTelegramBackup().then((result) => {
      if (!active) return;
      setSettings(result);
      setChatId(result.chatId);
      setSendTime(result.sendTime);
      setEnabled(result.enabled);
    }).catch((failure: Error) => {
      if (active) setError(failure.message);
    });
    return () => { active = false; };
  }, [loadAttempt]);

  const changed = Boolean(settings && (botToken || chatId !== settings.chatId || sendTime !== settings.sendTime || enabled !== settings.enabled));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setPending("save");
    setError("");
    try {
      const result = await api.saveTelegramBackup({ botToken: botToken.trim() || undefined, chatId, enabled, sendTime });
      setSettings(result);
      setChatId(result.chatId);
      setBotToken("");
      toast.success("تنظیمات بکاپ ذخیره شد");
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(null);
    }
  }

  async function sendNow() {
    setPending("send");
    setError("");
    try {
      setSettings(await api.sendTelegramBackup());
      toast.success("فایل بکاپ به تلگرام ارسال شد");
    } catch (failure) {
      setError((failure as Error).message);
      const latest = await api.getTelegramBackup().catch(() => null);
      if (latest) setSettings(latest);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl md:text-3xl font-bold">بکاپ تلگرام</h1>
        <p className="mt-2 text-sm leading-7 text-muted">بکاپ کاربران، سرورها و اتصال‌های آن‌ها را در چت خصوصی بات دریافت کنید.</p>
      </header>

      {error && <p role="alert" className="rounded-[10px] border border-danger/40 bg-danger/10 p-3 text-sm text-danger">{error}</p>}
      {!settings ? (
        error ? <Button variant="ghost" onClick={() => { setError(""); setLoadAttempt(loadAttempt + 1); }}>تلاش دوباره</Button> :
          <LoadingRegion label="در حال بارگیری تنظیمات بکاپ"><Skeleton className="h-52 w-full max-w-3xl" /></LoadingRegion>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Card className="p-5 sm:p-6">
            <form onSubmit={save} className="space-y-5">
              <h2 className="text-base font-semibold">تنظیمات بات</h2>
              <p className="text-sm leading-7 text-muted">
                با <a className="text-signal underline underline-offset-4" href="https://t.me/BotFather" target="_blank" rel="noreferrer">BotFather</a> یک بات بسازید.
                در چت خصوصی آن <bdi dir="ltr">/start</bdi> بزنید و توکن بات و شناسه عددی حساب تلگرام خود را وارد کنید.
              </p>
              <fieldset disabled={Boolean(pending)} className="space-y-4">
                <label className="block space-y-2 text-sm">
                  <span>توکن بات</span>
                  <Input dir="ltr" type="password" autoComplete="new-password" spellCheck={false} required={!settings.configured}
                    value={botToken} placeholder={settings.configured ? "••••••••••••••••" : ""} onChange={(event) => setBotToken(event.target.value)} />
                  {settings.configured && <span className="block text-xs text-muted">برای استفاده از توکن ذخیره‌شده، این کادر را خالی بگذارید.</span>}
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block space-y-2 text-sm">
                    <span>شناسه عددی چت خصوصی</span>
                    <Input dir="ltr" inputMode="numeric" pattern="[1-9][0-9]{0,15}" required value={chatId} onChange={(event) => setChatId(event.target.value.trim())} />
                    <span className="block text-xs leading-5 text-muted">شناسه حساب را از <a className="text-signal underline underline-offset-4" href="https://t.me/userinfobot" target="_blank" rel="noreferrer">userinfobot</a> بگیرید.</span>
                  </label>
                  <label className="block space-y-2 text-sm">
                    <span>ساعت ارسال به وقت تهران</span>
                    <Input dir="ltr" type="time" required value={sendTime} onChange={(event) => setSendTime(event.target.value)} />
                  </label>
                </div>
                <label className="flex min-h-11 items-center gap-3 border-t border-line pt-3 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-signal" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
                  ارسال خودکار هر شب
                </label>
              </fieldset>
              <Button type="submit" disabled={!changed || Boolean(pending)}>{pending === "save" ? "در حال ذخیره…" : "ذخیره تنظیمات"}</Button>
            </form>
          </Card>
          <Card className="p-5 sm:p-6">
            <h2 className="font-semibold">وضعیت ارسال</h2>
            <dl className="mt-4 divide-y divide-line border-y border-line text-sm">
              <div className="flex justify-between gap-3 py-3.5">
                <dt className="text-muted">ارسال خودکار</dt>
                <dd className={settings.enabled ? "text-mint" : ""}>{settings.enabled ? "فعال" : "غیرفعال"}</dd>
              </div>
              <div className="flex justify-between gap-3 py-3.5">
                <dt className="text-muted">آخرین ارسال موفق</dt>
                <dd>{settings.lastSentAt ? tehranDate.format(new Date(settings.lastSentAt)) : "هنوز ارسال نشده"}</dd>
              </div>
            </dl>
            {settings.lastError && settings.lastError !== error && <p className="mt-3 text-sm leading-6 text-danger">{settings.lastError}</p>}
            <div className="mt-5 space-y-3">
              <Button variant="ghost" type="button" disabled={!settings.configured || changed || Boolean(pending)} onClick={sendNow}>
                {pending === "send" ? "در حال ارسال…" : "ارسال بکاپ الآن"}
              </Button>
              <p className="text-xs leading-6 text-muted">فایل بکاپ شامل رمز سرورها و لینک‌های اشتراک است.</p>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
