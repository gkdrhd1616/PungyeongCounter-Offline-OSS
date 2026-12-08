// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import type { CounterPinCredentials } from "@/auth/counter-pin-login";
import {
  processPriceCorrectionChangeSchema, processPriceCorrectionPreviewRequestSchema, processPriceCorrectionRequestSchema,
} from "@/domain/process-price-correction-contracts";
import { createLocalCounterApi } from "@/offline/local-counter-api";
import { createLocalGarmentWork } from "@/offline/local-garment-work";
import type { LaundryDatabase } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import { HandoffService } from "@/server/handoff-service";
import { IntakeSubmissionCore } from "@/server/intake-submission-core";
import { submitIntakeHttp, type IntakeSubmissionHttpDependencies } from "@/server/intake-submission-http";
import { LaundryMethodService } from "@/server/laundry-method-service";
import { getPaymentLedgerHttp } from "@/server/payment-http";
import { PaymentLedgerReader } from "@/server/payment-ledger-reader";
import { PaymentPostingCore } from "@/server/payment-posting-core";
import { getPaymentPostingContextHttp, postPaymentOperationHttp } from "@/server/payment-posting-http";
import { processPriceCorrectionErrorResponse } from "@/server/process-price-correction-http";
import { ProcessPriceCorrectionService } from "@/server/process-price-correction-service";

type Options = Readonly<{
  origin: string;
  storeId: string;
  database: LaundryDatabase;
  credentials: CounterPinCredentials;
  downloadBackup: () => Promise<Response>;
  now?: () => Date;
}>;

const pendingQuote = processPriceCorrectionPreviewRequestSchema.omit({ changes: true })
  .extend({ newListPriceWon: processPriceCorrectionChangeSchema.shape.newListPriceWon });
const pendingSave = pendingQuote.extend({
  processLineId: z.uuid(),
  operationKey: processPriceCorrectionRequestSchema.shape.operationKey,
  quoteHash: processPriceCorrectionRequestSchema.shape.quoteHash,
});

export function createLocalCounterRuntime({ origin, storeId, database, credentials, downloadBackup, now }: Options) {
  const intake = new IntakeSubmissionCore(database, {}, now);
  const submit: IntakeSubmissionHttpDependencies["service"]["submit"] = async (id, request) => {
    const { source, sourceOrderId, orderHubPickupSource, deliveryPlan, outboundHandoffMethod } = request.input;
    if ((source !== "WALK_IN" && source !== "PHONE") || sourceOrderId !== undefined || orderHubPickupSource !== undefined
      || deliveryPlan !== undefined || outboundHandoffMethod === "ORDERHUB_DELIVERY" || outboundHandoffMethod === "LOCKER") {
      throw new IntakeServiceError("OFFLINE_INTAKE_NOT_SUPPORTED", "매장 접수와 매장 수령만 지원합니다.", 400);
    }
    return intake.submit(id, request);
  };

  const payment = new PaymentPostingCore(database);
  const post: PaymentPostingCore["post"] = async (id, request) => {
    if (request.operationKind !== "PAYMENT" || "chargeBasisMode" in request || request.tenders.some(({ method }) => method !== "CASH")) {
      throw new IntakeServiceError("OFFLINE_PAYMENT_NOT_SUPPORTED", "확정된 금액에서 실제로 받은 현금만 기록할 수 있습니다.", 400);
    }
    return payment.post(id, request);
  };
  const paymentDependencies = { service: { getContext: payment.getContext.bind(payment), post }, storeId };
  const reader = { service: new PaymentLedgerReader(database), storeId };
  const garments = createLocalGarmentWork(database, storeId, {
    handoff: (transaction) => new HandoffService(transaction, async () => null),
  });
  const methods = new LaundryMethodService(database);
  const priceService = new ProcessPriceCorrectionService(database);

  async function price(request: Request, action: "context" | "preview" | "save"): Promise<Response> {
    try {
      const url = new URL(request.url);
      const intakeId = z.uuid().parse(url.searchParams.get("intakeId"));
      const itemId = z.uuid().parse(url.searchParams.get("itemId"));
      if (url.searchParams.size !== 2) throw new IntakeServiceError("INVALID_INPUT", "", 400);
      const context = await priceService.getContext(storeId, intakeId, itemId);
      const selected = context.lines.find((line) => line.role === "BASE" && !line.productGroupPrice);
      const canConfirm = context.canCorrect && selected?.current.priceStatus === "UNDECIDED" && selected.current.finalPriceWon === null;
      if (action === "context") {
        return Response.json({
          actionKind: "CONFIRM", canChange: canConfirm, expected: context.expected,
          currentItemSnapshot: { finalPriceWon: selected?.current.finalPriceWon ?? null },
          blockedReason: context.blockedReason,
        });
      }
      const raw: unknown = await request.json();
      if (action === "preview") {
        if (!canConfirm) throw new IntakeServiceError("PROCESS_PRICE_NOT_ALLOWED", "", 409);
        const input = pendingQuote.parse(raw);
        const preview = await priceService.preview(storeId, intakeId, itemId, {
          expected: input.expected, reason: input.reason, changes: [{ processLineId: selected.processLineId, newListPriceWon: input.newListPriceWon }],
        });
        return Response.json({
          actionKind: "CONFIRM", input: { ...input, processLineId: selected.processLineId }, quoteHash: preview.quoteHash,
          afterIntakeTotalWon: preview.afterTotalWon,
        });
      }
      const receipt = pendingSave.parse(raw);
      if (receipt.processLineId !== selected?.processLineId) throw new IntakeServiceError("PROCESS_PRICE_INVALID_CHANGE", "", 400);
      if (!canConfirm) {
        const prior = await database.query(
          `SELECT id FROM native_intake_process_price_corrections
           WHERE store_id=$1 AND intake_id=$2 AND item_id=$3 AND operation_key=$4`,
          [storeId, intakeId, itemId, receipt.operationKey],
        );
        if (!prior.rows.length) throw new IntakeServiceError("PROCESS_PRICE_NOT_ALLOWED", "", 409);
      }
      return Response.json(await priceService.save(storeId, intakeId, itemId, {
        expected: receipt.expected, reason: receipt.reason, operationKey: receipt.operationKey, quoteHash: receipt.quoteHash,
        changes: [{ processLineId: receipt.processLineId, newListPriceWon: receipt.newListPriceWon }],
      }));
    } catch (error) {
      return processPriceCorrectionErrorResponse(error instanceof SyntaxError ? new IntakeServiceError("INVALID_JSON", "", 400) : error);
    }
  }

  return createLocalCounterApi(origin, credentials, {
    readCatalog: async () => {
      const { rows: items } = await database.query(
        `SELECT id,item_name AS name,list_price_won AS "priceWon" FROM price_catalog_items
         WHERE store_id=$1 AND customer_visible ORDER BY sort_order,id`,
        [storeId],
      );
      const laundry = await methods.listExisting(storeId);
      return Response.json({ items, methods: laundry.map(({ id, name }) => ({ id, name })) });
    },
    submitIntake: (request) => submitIntakeHttp(request, { service: { submit }, storeId }),
    findGarment: garments.findTag,
    completeGarment: garments.completeTag,
    handoffGarment: garments.handoffTag,
    readPriceContext: (request) => price(request, "context"),
    previewPrice: (request) => price(request, "preview"),
    savePrice: (request) => price(request, "save"),
    readPostingContext: (request, id) => getPaymentPostingContextHttp(request, id, paymentDependencies),
    postPayment: (request) => postPaymentOperationHttp(request, paymentDependencies),
    readPaymentDetail: (_request, id) => getPaymentLedgerHttp(id, reader),
    downloadBackup,
  });
}
