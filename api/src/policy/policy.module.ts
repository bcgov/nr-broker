import { Global, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { GlobalActionService } from './global-action.service';
import { PolicyController } from './policy.controller';
import { PolicyInputVerifyService } from './policy-input-verify.service';
import { PolicyService } from './policy.service';

/**
 * The policy module provides a service that wraps
 * `@open-policy-agent/opa-wasm`. It loads a compiled Rego policy from a
 * configured HTTP or file location and audits each decision. It also provides the
 * global actions allowed for a user's roles, and the administrative endpoint that
 * verifies a policy input against a recorded digest. The module is global because
 * the authentication guards, which are created in each controller's module, use it.
 */
@Global()
@Module({
  // AuthModule provides the BrokerOidcAuthGuard used by the controller. The
  // guard is instantiated in this module's context, so the persistence
  // providers it depends on must be imported here as well.
  imports: [AuditModule, AuthModule, PersistenceModule],
  controllers: [PolicyController],
  providers: [PolicyService, GlobalActionService, PolicyInputVerifyService],
  exports: [PolicyService, GlobalActionService],
})
export class PolicyModule {}
