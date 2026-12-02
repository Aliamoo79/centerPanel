CREATE TABLE "TelegramBackupSettings" (
    "id" INTEGER NOT NULL PRIMARY KEY,
    "encryptedToken" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "sendTime" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "connectionId" TEXT NOT NULL,
    "lastAttemptAt" DATETIME,
    "lastScheduledDay" TEXT,
    "lastSentAt" DATETIME,
    "lastError" TEXT
);
