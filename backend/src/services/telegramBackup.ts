import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import type { TelegramBackupSettings } from "@prisma/client";
import { prisma } from "../db";
import { AppError } from "../lib/errors";
import { logger } from "../lib/logger";
import { exportBackup } from "./backup";

const settingsId = 1;
const retryIntervalMs = 10 * 60_000;
const checkIntervalMs = 60_000;
const creditNumber = new Intl.NumberFormat("fa-IR");
const tehranClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Tehran",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function tehranDateAndTime(now: Date) {
  const parts = Object.fromEntries(tehranClock.formatToParts(now).map(({ type, value }) => [type, value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function encryptionKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new AppError("برای ذخیره توکن تلگرام، JWT_SECRET را روی سرور تنظیم کنید.", 503);
  return createHash("sha256").update("centerpanel/telegram-backup/v1\0").update(secret).digest();
}

function encryptToken(token: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), nonce);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), ciphertext].map((part) => part.toString("hex")).join(".");
}

function decryptToken(encryptedToken: string) {
  try {
    const [nonce, tag, ciphertext] = encryptedToken.split(".").map((part) => Buffer.from(part, "hex"));
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new AppError("توکن ذخیره‌شده قابل خواندن نیست. توکن بات را دوباره وارد و ذخیره کنید.", 409);
  }
}

async function telegramRequest<T>(token: string, method: "getChat" | "sendDocument", body: URLSearchParams | FormData) {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(method === "getChat" ? 15_000 : 60_000),
    });
  } catch {
    throw new AppError("سرور پنل نتوانست به تلگرام وصل شود.", 502);
  }

  const result = await response.json().catch(() => null) as { ok?: boolean; result?: T } | null;
  if (response.ok && result?.ok && result.result) return result.result;
  if (response.status === 401 || response.status === 404) throw new AppError("توکن بات تلگرام معتبر نیست.");
  if (response.status === 400 || response.status === 403) {
    throw new AppError("بات به این چت دسترسی ندارد یا فایل رد شد. شناسه چت را بررسی کنید و در بات /start بزنید.");
  }
  if (response.status === 429) throw new AppError("تلگرام تعداد درخواست‌ها را محدود کرده است. چند دقیقه بعد دوباره تلاش کنید.", 502);
  throw new AppError("تلگرام درخواست بکاپ را تأیید نکرد.", 502);
}

export async function getTelegramBackupSettings() {
  const settings = await prisma.telegramBackupSettings.findUnique({ where: { id: settingsId } });
  return {
    configured: Boolean(settings),
    chatId: settings?.chatId ?? "",
    sendTime: settings?.sendTime ?? "01:00",
    enabled: settings?.enabled ?? false,
    lastSentAt: settings?.lastSentAt ?? null,
    lastError: settings?.lastError ?? null,
  };
}

export async function saveTelegramBackupSettings(input: { botToken?: string; chatId: string; sendTime: string; enabled: boolean }) {
  const existing = await prisma.telegramBackupSettings.findUnique({ where: { id: settingsId } });
  const { botToken, chatId, sendTime, enabled } = input;
  const schedule = { sendTime, enabled };
  if (existing && !botToken && existing.chatId === chatId) {
    await prisma.telegramBackupSettings.update({
      where: { id: settingsId },
      data: schedule,
    });
    return getTelegramBackupSettings();
  }

  const token = botToken ?? (existing && decryptToken(existing.encryptedToken));
  if (!token) throw new AppError("توکن بات تلگرام را وارد کنید.");
  const encryptedToken = encryptToken(token);
  const chat = await telegramRequest<{ id: number; type: string }>(token, "getChat", new URLSearchParams({ chat_id: chatId }));
  if (chat.type !== "private" || String(chat.id) !== chatId) {
    throw new AppError("مقصد بکاپ باید یک چت خصوصی با بات باشد.");
  }
  const connection = { ...schedule, chatId, encryptedToken, connectionId: randomUUID() };
  await prisma.telegramBackupSettings.upsert({
    where: { id: settingsId },
    create: { id: settingsId, ...connection },
    update: { ...connection, lastAttemptAt: null, lastScheduledDay: null, lastSentAt: null, lastError: null },
  });
  return getTelegramBackupSettings();
}

let sending = false;

async function sendBackup(settings: TelegramBackupSettings, scheduledDay?: string) {
  const connection = { id: settingsId, connectionId: settings.connectionId };
  try {
    const token = decryptToken(settings.encryptedToken);
    const backup = await exportBackup();
    const document = new Blob([JSON.stringify(backup)], { type: "application/json" });
    if (document.size > 50_000_000) throw new AppError("اندازه فایل بکاپ از سقف ۵۰ مگابایتی تلگرام بیشتر است.");
    const day = tehranDateAndTime(new Date(backup.exportedAt)).day;
    const form = new FormData();
    form.set("chat_id", settings.chatId);
    form.set("document", document, `vpn-center-backup-${day}.json`);
    form.set("caption", `ماندهٔ اعتبار فروشنده ${creditNumber.format(backup.data.creditBalance)} هزار تومان است.`);

    await telegramRequest(token, "sendDocument", form);
    await prisma.telegramBackupSettings.updateMany({
      where: connection,
      data: { lastSentAt: new Date(), lastError: null, ...(scheduledDay ? { lastScheduledDay: scheduledDay } : {}) },
    });
    logger.info("telegram_backup_sent", "Backup delivered to Telegram", { scheduled: Boolean(scheduledDay) });
  } catch (error) {
    const failure = error instanceof AppError ? error : new AppError("آماده‌سازی یا ثبت وضعیت بکاپ انجام نشد.", 500);
    await prisma.telegramBackupSettings.updateMany({ where: connection, data: { lastError: failure.message } });
    logger.warn("telegram_backup_failed", failure.message);
    throw failure;
  }
}

export async function sendTelegramBackupNow() {
  if (sending) throw new AppError("یک بکاپ در حال ارسال است. کمی بعد دوباره تلاش کنید.", 409);
  sending = true;
  try {
    const settings = await prisma.telegramBackupSettings.findUnique({ where: { id: settingsId } });
    if (!settings) throw new AppError("ابتدا تنظیمات بات تلگرام را ذخیره کنید.");
    await sendBackup(settings);
    return getTelegramBackupSettings();
  } finally {
    sending = false;
  }
}

async function checkSchedule() {
  if (sending) return;
  sending = true;
  try {
    const now = new Date();
    const { day, time } = tehranDateAndTime(now);
    const settings = await prisma.telegramBackupSettings.findUnique({ where: { id: settingsId } });
    if (!settings?.enabled || time < settings.sendTime || settings.lastScheduledDay === day) return;
    const claim = await prisma.telegramBackupSettings.updateMany({
      where: {
        id: settingsId,
        connectionId: settings.connectionId,
        enabled: true,
        sendTime: settings.sendTime,
        lastScheduledDay: settings.lastScheduledDay,
        OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lte: new Date(now.getTime() - retryIntervalMs) } }],
      },
      data: { lastAttemptAt: now },
    });
    if (claim.count) await sendBackup(settings, day);
  } finally {
    sending = false;
  }
}

export function startTelegramBackupScheduler() {
  const check = () => {
    void checkSchedule().catch((error: unknown) => {
      if (!(error instanceof AppError)) logger.error("telegram_backup_scheduler_failed", "Could not check the Telegram backup schedule");
    });
  };
  check();
  setInterval(check, checkIntervalMs).unref();
}
