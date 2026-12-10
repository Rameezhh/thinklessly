-- Add the full chosen decision for future fine-tuning (additive).
ALTER TABLE "AgentDecision" ADD COLUMN "element" INTEGER;
ALTER TABLE "AgentDecision" ADD COLUMN "value" TEXT;
ALTER TABLE "AgentDecision" ADD COLUMN "reason" TEXT;