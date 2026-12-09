import { Global, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { GlobalActionService } from './global-action.service';
import { PolicyService } from './policy.service';

/**
 * The policy module provides a service that wraps
 * `@open-policy-agent/opa-wasm`. It loads a compiled Rego policy from a
 * configured HTTP or file location and audits each decision. It also provides the
 * global actions allowed for a user's roles. The module is global because the
 * authentication guards, which are created in each controller's module, use it.
 */
@Global()
@Module({
  imports: [AuditModule],
  providers: [PolicyService, GlobalActionService],
  exports: [PolicyService, GlobalActionService],
})
export class PolicyModule {}
