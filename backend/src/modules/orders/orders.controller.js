import { OrdersService } from './orders.service.js';
import { OrderWorkflowService } from './orderWorkflow.service.js';
import { OrderAnalyticsService } from './orderAnalytics.service.js';
import { sendSuccess } from '../../utils/response.util.js';

export class OrdersController {
  static async list(req, res, next) {
    try {
      const result = await OrdersService.listOrders({
        actor: req.user,
        filters: req.query,
      });

      return sendSuccess(res, 200, result.data, result.meta);
    } catch (error) {
      next(error);
    }
  }

  static async getById(req, res, next) {
    try {
      const { id } = req.params;
      const order = await OrdersService.getOrderById({
        actor: req.user,
        id,
      });

      return sendSuccess(res, 200, order);
    } catch (error) {
      next(error);
    }
  }

  static async getTimeline(req, res, next) {
    try {
      const { id } = req.params;
      const timeline = await OrdersService.getOrderTimeline({
        actor: req.user,
        id,
        cursor: req.query.cursor,
        limit: req.query.limit,
      });

      return sendSuccess(res, 200, timeline);
    } catch (error) {
      next(error);
    }
  }

  static async getStatuses(req, res, next) {
    try {
      const statuses = await OrdersService.getOrderStatuses();
      return sendSuccess(res, 200, statuses.data, statuses.meta);
    } catch (error) {
      next(error);
    }
  }

  static async analytics(req, res, next) {
    try {
      return sendSuccess(res, 200, await OrderAnalyticsService.getAnalytics({ actor: req.user, filters: req.query }));
    } catch (error) {
      next(error);
    }
  }

  static async eligibleEmployees(req, res, next) {
    try {
      return sendSuccess(res, 200, await OrderWorkflowService.listEligibleEmployees({ actor: req.user, id: req.params.id }));
    } catch (error) {
      next(error);
    }
  }

  static async assign(req, res, next) {
    try {
      return sendSuccess(res, 200, await OrderWorkflowService.assign({
        actor: req.user, id: req.params.id, employeeId: req.body.employee_id, note: req.body.note, req,
      }));
    } catch (error) {
      next(error);
    }
  }

  static async startPreparation(req, res, next) {
    try {
      return sendSuccess(res, 200, await OrderWorkflowService.startPreparation({
        actor: req.user, id: req.params.id, note: req.body?.note, req,
      }));
    } catch (error) {
      next(error);
    }
  }

  static async completePreparation(req, res, next) {
    try {
      return sendSuccess(res, 200, await OrderWorkflowService.completePreparation({
        actor: req.user, id: req.params.id, note: req.body?.note, req,
      }));
    } catch (error) {
      next(error);
    }
  }

  static async startDelivery(req, res, next) {
    try {
      return sendSuccess(res, 200, await OrderWorkflowService.startDelivery({
        actor: req.user, id: req.params.id, deliveryEmployeeId: req.body.delivery_employee_id, note: req.body.note, req,
      }));
    } catch (error) {
      next(error);
    }
  }

  static async completeDelivery(req, res, next) {
    try {
      return sendSuccess(res, 200, await OrderWorkflowService.completeDelivery({
        actor: req.user, id: req.params.id, note: req.body?.note, req,
      }));
    } catch (error) {
      next(error);
    }
  }

  static async addNote(req, res, next) {
    try {
      return sendSuccess(res, 201, await OrderWorkflowService.addNote({
        actor: req.user, id: req.params.id, note: req.body.note, req,
        idempotencyKey: req.get('Idempotency-Key')?.slice(0, 100) || null,
      }));
    } catch (error) {
      next(error);
    }
  }

  static async updateStatus(req, res, next) {
    try {
      return sendSuccess(res, 200, await OrderWorkflowService.updateExternalStatus({
        actor: req.user, id: req.params.id, status: req.body.status, reason: req.body.reason, req,
      }));
    } catch (error) {
      next(error);
    }
  }
}
