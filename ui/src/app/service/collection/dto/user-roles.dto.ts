import { IsDefined, IsOptional, IsString } from 'class-validator';
import { UserBaseDto } from '../../persistence/dto/user.dto';
import { GlobalAction } from '../../policy/dto/global-action.dto';

export class UserRolesDto extends UserBaseDto {
  @IsDefined()
  @IsString()
  vertex!: string;

  @IsDefined()
  @IsString({ each: true })
  roles!: string[];

  /**
   * Global actions allowed for the user's roles. Static for a logged in user.
   */
  @IsOptional()
  @IsString({ each: true })
  globalActions?: GlobalAction[];

  constructor(vertex: string) {
    super();
    this.vertex = vertex;
  }
}
