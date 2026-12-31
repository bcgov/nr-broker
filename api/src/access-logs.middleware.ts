import { Injectable, NestMiddleware } from '@nestjs/common';
import { AuditService } from './audit/audit.service';

@Injectable()
export class AccessLogsMiddleware implements NestMiddleware {
  constructor(private readonly auditService: AuditService) {}

  use(req: any, res: any, next: () => void) {
    const startDate = Temporal.Now.instant();
    res.on('finish', () => {
      this.auditService.recordHttpAccess(req, res, startDate, Temporal.Now.instant());
    });
    next();
  }
}
