-- CreateTable
CREATE TABLE "FmsSyncState" (
    "companyId" TEXT NOT NULL,
    "lastSuccessAt" TIMESTAMP(3),
    "lastDataChangeAt" TIMESTAMP(3),
    "lastFailureAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FmsSyncState_pkey" PRIMARY KEY ("companyId")
);

-- AddForeignKey
ALTER TABLE "FmsSyncState" ADD CONSTRAINT "FmsSyncState_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

