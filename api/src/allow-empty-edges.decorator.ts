import { SetMetadata } from '@nestjs/common';
import { GlobalAction } from './policy/dto/global-action.dto';

export interface AllowEmptyEdgesArgs {
  /** Global action the user must be allowed to add edges to an empty vertex. */
  action: GlobalAction;
  /** Collections of the target vertex that may receive the first edge. */
  collections: string[];
}

export const ALLOW_EMPTY_EDGE_METADATA_KEY = 'allow-empty-edge';
export const AllowEmptyEdges = (arg: AllowEmptyEdgesArgs) =>
  SetMetadata(ALLOW_EMPTY_EDGE_METADATA_KEY, arg);
