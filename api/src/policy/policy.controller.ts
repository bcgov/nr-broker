import { Body, Controller, Post, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiResponse, ApiTags } from '@nestjs/swagger';

import { BrokerOidcAuthGuard } from '../auth/broker-oidc-auth.guard';
import { RequireGlobalAction } from '../require.decorator';
import { PolicyInputVerifyService } from './policy-input-verify.service';
import {
  PolicyAuditHashDto,
  PolicyAuditHashResultDto,
} from './dto/policy-decision-input-verify.dto';

/**
 * The policy endpoints. These are administrative: they expose how the policy is
 * configured and let an administrator confirm what a decision was made about,
 * without the audit log ever carrying the decision input or an oversized
 * result itself.
 */
@ApiTags('policy')
@Controller({
  path: 'policy',
  version: '1',
})
export class PolicyController {
  constructor(private readonly inputVerify: PolicyInputVerifyService) {}

  /**
   * Computes the audit hash for a policy input or result.
   *
   * This lets an administrator compute the digest, so they can compare it against the recorded digest in
   * the audit log. Supply exactly one of `input` or `result`: the input is digested as canonical JSON and
   * matches `policy.input_digest`, while the result is digested as plain JSON and matches `policy.result_digest`.
   * Restricted to: policy:audit-hash:view
   */
  @Post('audit-hash')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @RequireGlobalAction('policy:audit-hash:view')
  @UsePipes(new ValidationPipe({ transform: true }))
  @ApiResponse({
    status: 200,
    description: 'The computed audit hash for the input or result',
    type: PolicyAuditHashResultDto,
  })
  auditHash(
    @Body() body: PolicyAuditHashDto,
  ): PolicyAuditHashResultDto {
    return this.inputVerify.auditHash(body);
  }
}
