import { ForbiddenError } from '../utils/errors.util.js';
import { hasPermission } from '../config/permissions.js';

export const authorize = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return next(new ForbiddenError('User role not identified'));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(new ForbiddenError('You do not have permission to perform this action'));
    }

    next();
  };
};

/**
 * Authorize by permission instead of role name. Passes when the role holds ANY of the listed permissions.
 */
export const requirePermission = (...permissions) => {
  return (req, res, next) => {
    if (!req.user || !permissions.some((p) => hasPermission(req.user.role, p))) {
      return next(new ForbiddenError('You do not have permission to perform this action'));
    }
    next();
  };
};
