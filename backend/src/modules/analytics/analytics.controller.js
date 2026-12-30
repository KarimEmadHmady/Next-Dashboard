import { AnalyticsService } from './analytics.service.js';
import { sendSuccess } from '../../utils/response.util.js';

const report = (name) => async (req, res, next) => {
  try {
    return sendSuccess(res, 200, await AnalyticsService[name]({ actor: req.user, filters: req.query }));
  } catch (error) {
    next(error);
  }
};

export const AnalyticsController = {
  overview: report('getOverview'),
  branches: report('getBranches'),
  employees: report('getEmployees'),
  bottlenecks: report('getBottlenecks'),
  trends: report('getTrends'),
  live: report('getLive'),

  async orders(req, res, next) {
    try {
      const { data, meta } = await AnalyticsService.getOrders({ actor: req.user, filters: req.query });
      return sendSuccess(res, 200, data, meta);
    } catch (error) {
      next(error);
    }
  },

  async thresholds(req, res, next) {
    try {
      return sendSuccess(res, 200, await AnalyticsService.getThresholds());
    } catch (error) {
      next(error);
    }
  },

  async updateThresholds(req, res, next) {
    try {
      return sendSuccess(res, 200, await AnalyticsService.updateThresholds({
        actor: req.user, thresholds: req.body.thresholds, req,
      }));
    } catch (error) {
      next(error);
    }
  },
};
