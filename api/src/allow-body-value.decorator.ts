import { SetMetadata } from '@nestjs/common';
import { GlobalAction } from './policy/dto/global-action.dto';

export interface AllowBodyValueArgs {
  path: string;
  value: string;
  /** Global action the user must also be allowed for the body value to apply. */
  action: GlobalAction;
}

export const ALLOW_BODY_VALUE_METADATA_KEY = 'allow-body-value';
export const AllowBodyValue = (arg: AllowBodyValueArgs[]) =>
  SetMetadata(ALLOW_BODY_VALUE_METADATA_KEY, arg);
