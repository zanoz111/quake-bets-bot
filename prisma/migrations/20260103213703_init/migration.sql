-- CreateTable
CREATE TABLE "User" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "tgId" BIGINT NOT NULL,
    "username" TEXT,
    "firstName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Bet" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "chatId" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "matchTitle" TEXT NOT NULL,
    "underdogName" TEXT NOT NULL,
    "oddsUnderdog" REAL NOT NULL,
    "oddsFavorite" REAL NOT NULL,
    "offeredById" INTEGER NOT NULL,
    "chosenById" INTEGER,
    "chosenSide" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "winnerSide" TEXT,
    "stake" REAL NOT NULL DEFAULT 1.0,
    CONSTRAINT "Bet_offeredById_fkey" FOREIGN KEY ("offeredById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Bet_chosenById_fkey" FOREIGN KEY ("chosenById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "User_tgId_key" ON "User"("tgId");
