import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { DatabaseService } from './db/service.js';
import { AuthController } from './auth/controller.js';
import { KakaoMockController } from './auth/kakao-mock-controller.js';
import { KakaoMockService } from './auth/kakao-mock-service.js';
import { CustomerController } from './customer/controller.js';
import { CustomerPushDeviceController } from './customer/push-devices.controller.js';
import { AdminDeletionRequestController } from './customer/deletion-requests.controller.js';
import { CatalogController } from './catalog/controller.js';
import { ShippingController } from './shipping/controller.js';
import { HomeAdminController, HomePublicController } from './home/controller.js';
import { CustomerCartController } from './checkout/cart.controller.js';
import { AdminReservationController, CustomerReservationController } from './checkout/reservation.controller.js';
import { PromotionAdminController } from './promotions/admin.controller.js';
import { CustomerPromotionController } from './promotions/customer.controller.js';
import { CustomerOrderController } from './orders/customer.controller.js';
import { AdminRefundController } from './refunds/admin.controller.js';
import { PgMockController } from './payments/pg-mock-controller.js';
import { PgMockService } from './payments/pg-mock-service.js';
import { CustomerRefundController } from './refunds/customer.controller.js';
import { SellerFulfillmentController } from './fulfillment/seller.controller.js';
import { AdminFulfillmentController } from './fulfillment/admin.controller.js';
import { AdminSupportQuestionController, CustomerSupportQuestionController,
  PublicSupportQuestionController, SellerSupportQuestionController } from './support/questions.controller.js';
import { CustomerSupportConfirmationController } from './support/confirmations.controller.js';
import { AdminSupportReviewController, CustomerSupportReviewController,
  PublicSupportReviewController } from './support/reviews.controller.js';
import { AdminSupportClaimController, CustomerSupportClaimController,
  SellerSupportClaimController } from './support/claims.controller.js';
import { AdminMonitoringController } from './monitoring/controller.js';
import { AdminSettlementController, SellerSettlementController } from './settlement/controller.js';

@Module({ controllers: [HealthController, AuthController, KakaoMockController, CustomerController, CustomerCartController,
  CustomerReservationController, AdminReservationController, CatalogController, ShippingController,
  HomeAdminController, HomePublicController, PromotionAdminController, CustomerPromotionController,
  CustomerOrderController, CustomerRefundController, AdminRefundController,
  SellerFulfillmentController, AdminFulfillmentController, CustomerSupportQuestionController,
  SellerSupportQuestionController, AdminSupportQuestionController, PublicSupportQuestionController,
  CustomerSupportConfirmationController, CustomerSupportReviewController,
  AdminSupportReviewController, PublicSupportReviewController, CustomerSupportClaimController,
  SellerSupportClaimController, AdminSupportClaimController, AdminMonitoringController,
  AdminSettlementController, SellerSettlementController, AdminDeletionRequestController,
  CustomerPushDeviceController, PgMockController],
  providers: [DatabaseService, KakaoMockService, PgMockService] })
export class AppModule {}
