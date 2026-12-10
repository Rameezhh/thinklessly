-- Agent foundation (additive only)
ALTER TABLE "Run" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Run" ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Run" ADD COLUMN "leaseAt" TIMESTAMP(3);
CREATE INDEX "Run_status_priority_scheduledAt_idx" ON "Run"("status", "priority", "scheduledAt");

CREATE TABLE "Upload" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Upload_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Upload_teamId_idx" ON "Upload"("teamId");

CREATE TABLE "AgentDecision" (
    "id" TEXT NOT NULL,
    "jobId" TEXT,
    "sessionId" TEXT,
    "step" TEXT NOT NULL,
    "maskedElements" TEXT NOT NULL,
    "goal" TEXT,
    "intentSpec" TEXT,
    "action" TEXT NOT NULL,
    "layer" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "trainingQuality" BOOLEAN NOT NULL DEFAULT false,
    "latencyMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentDecision_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AgentDecision_verified_idx" ON "AgentDecision"("verified");
CREATE INDEX "AgentDecision_createdAt_idx" ON "AgentDecision"("createdAt");
CREATE INDEX "AgentDecision_sessionId_idx" ON "AgentDecision"("sessionId");
CREATE INDEX "AgentDecision_jobId_idx" ON "AgentDecision"("jobId");