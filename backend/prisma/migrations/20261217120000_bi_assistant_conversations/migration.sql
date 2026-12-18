-- CreateTable
CREATE TABLE "BiConversation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BiConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BiMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "answer" JSONB NOT NULL,
    "evidence" JSONB,
    "method" "ScoreMethod" NOT NULL DEFAULT 'RULE_BASED',
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BiMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BiConversation_companyId_userId_updatedAt_idx" ON "BiConversation"("companyId", "userId", "updatedAt");

-- CreateIndex
CREATE INDEX "BiMessage_conversationId_createdAt_idx" ON "BiMessage"("conversationId", "createdAt");

-- AddForeignKey
ALTER TABLE "BiConversation" ADD CONSTRAINT "BiConversation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BiConversation" ADD CONSTRAINT "BiConversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BiMessage" ADD CONSTRAINT "BiMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "BiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

