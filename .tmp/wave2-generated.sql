-- CreateTable
CREATE TABLE "PaymentOrder" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "keyId" VARCHAR(100) NOT NULL,
    "providerOrderId" VARCHAR(100),
    "amountPaise" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "creationStatus" VARCHAR(32) NOT NULL DEFAULT 'CREATING',
    "settledPaymentId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PaymentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAttempt" (
    "id" UUID NOT NULL,
    "paymentOrderId" UUID NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "providerPaymentId" VARCHAR(100),
    "amountPaise" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "status" VARCHAR(32) NOT NULL DEFAULT 'CREATED',
    "providerStatus" VARCHAR(40),
    "providerAmountPaise" INTEGER,
    "providerCurrency" VARCHAR(10),
    "providerOrderId" VARCHAR(100),
    "method" VARCHAR(40),
    "failureCode" VARCHAR(100),
    "failureDescription" VARCHAR(200),
    "verifiedAt" TIMESTAMPTZ(3),
    "capturedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentRefund" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "providerRefundId" VARCHAR(100),
    "amountPaise" INTEGER NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "initiatedBy" UUID,
    "status" VARCHAR(32) NOT NULL DEFAULT 'REQUESTED',
    "providerStatus" VARCHAR(40),
    "failureDescription" VARCHAR(200),
    "verifiedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PaymentRefund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentException" (
    "id" UUID NOT NULL,
    "paymentOrderId" UUID NOT NULL,
    "deduplicationKey" VARCHAR(200) NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    "resolutionReason" VARCHAR(500),
    "resolvedBy" UUID,
    "resolvedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PaymentException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommerceNotification" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "deduplicationKey" VARCHAR(200) NOT NULL,
    "kind" VARCHAR(60) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommerceNotification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_orderId_key" ON "PaymentOrder"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_providerOrderId_key" ON "PaymentOrder"("providerOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_settledPaymentId_key" ON "PaymentOrder"("settledPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_providerPaymentId_key" ON "PaymentAttempt"("providerPaymentId");

-- CreateIndex
CREATE INDEX "PaymentAttempt_status_createdAt_idx" ON "PaymentAttempt"("status", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_paymentOrderId_attemptNumber_key" ON "PaymentAttempt"("paymentOrderId", "attemptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_paymentOrderId_idempotencyKey_key" ON "PaymentAttempt"("paymentOrderId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentRefund_idempotencyKey_key" ON "PaymentRefund"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentRefund_providerRefundId_key" ON "PaymentRefund"("providerRefundId");

-- CreateIndex
CREATE INDEX "PaymentRefund_paymentId_createdAt_idx" ON "PaymentRefund"("paymentId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentRefund_status_createdAt_idx" ON "PaymentRefund"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentException_deduplicationKey_key" ON "PaymentException"("deduplicationKey");

-- CreateIndex
CREATE INDEX "PaymentException_status_createdAt_idx" ON "PaymentException"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommerceNotification_deduplicationKey_key" ON "CommerceNotification"("deduplicationKey");

-- CreateIndex
CREATE INDEX "CommerceNotification_status_nextAttemptAt_idx" ON "CommerceNotification"("status", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "PaymentOrder" ADD CONSTRAINT "PaymentOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_paymentOrderId_fkey" FOREIGN KEY ("paymentOrderId") REFERENCES "PaymentOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentRefund" ADD CONSTRAINT "PaymentRefund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PaymentAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentException" ADD CONSTRAINT "PaymentException_paymentOrderId_fkey" FOREIGN KEY ("paymentOrderId") REFERENCES "PaymentOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommerceNotification" ADD CONSTRAINT "CommerceNotification_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
