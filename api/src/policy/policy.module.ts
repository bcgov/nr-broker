import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PolicyService } from './policy.service';

/**
 * The policy module provides a service that wraps
 * `@open-policy-agent/opa-wasm`. It loads a compiled Rego policy from a
 * configured HTTP or file location and audits each decision.
 */
@Module({
  imports: [AuditModule],
  providers: [PolicyService],
  exports: [PolicyService],
})
export class PolicyModule {}
