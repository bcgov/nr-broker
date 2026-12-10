import { CommonModule } from '@angular/common';
import { Component, input, inject, ChangeDetectionStrategy, computed, TemplateRef } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSnackBar, MatSnackBarConfig } from '@angular/material/snack-bar';

import { CollectionApiService } from '../../service/collection-api.service';
import { HealthStatusService } from '../../service/health-status.service';
import { CONFIG_RECORD, SYNC_QUEUE_CONFIG_RECORD } from '../../app-initialize.factory';
import { DetailsItemComponent } from '../../shared/details-item/details-item.component';
import { CollectionNames, CollectionValues } from '../../service/persistence/dto/collection-dto-union.type';
import { SyncStatusDto } from '../../service/persistence/dto/sync-status.dto';
import { CollectionConfigDto } from '../../service/persistence/dto/collection-config.dto';
import { CollectionConfigNameRecord } from '../../service/graph.types';
import {
  CollectionSyncQueueRuleDto,
  CollectionSyncTraversalRule,
} from '../../service/persistence/dto/collection-sync-queue-rule.dto';
import {
  CollectionSyncRequirement,
} from '../../service/persistence/dto/sync-queue-config.dto';
import {
  SyncQueueHelpDialogComponent,
} from '../sync-queue-help-dialog/sync-queue-help-dialog.component';
import {
  SyncDiagnosticDialogComponent,
} from '../sync-diagnostic-dialog/sync-diagnostic-dialog.component';
import { PermissionService } from '../../service/permission.service';

interface ResolvedSyncQueueAction {
  queue: string;
  label: string;
  summary: string;
  source: 'queue' | 'traverse';
  traverseSummary?: string;
  requiredEnabledProperty?: string;
  queuedStatusProperty?: string;
  requires?: CollectionSyncRequirement;
}

@Component({
  selector: 'app-inspector-repository-sync',
  imports: [
    CommonModule,
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    DetailsItemComponent,
  ],
  templateUrl: './inspector-repository-sync.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './inspector-repository-sync.component.scss',
})
export class InspectorRepositorySyncComponent {
  readonly syncStateLabels: Record<NonNullable<SyncStatusDto['state']>, string> = {
    success: 'Successful',
    failure: 'Failed',
    partial: 'Partially completed',
    skipped: 'Skipped',
  };

  private readonly snackBar = inject(MatSnackBar);
  private readonly dialog = inject(MatDialog);
  private readonly collectionApi = inject(CollectionApiService);
  private readonly healthStatus = inject(HealthStatusService);
  private readonly configRecord = inject<CollectionConfigNameRecord>(CONFIG_RECORD);
  private readonly syncQueueConfigRecord = inject(SYNC_QUEUE_CONFIG_RECORD);

  readonly collection = input.required<CollectionNames>();
  readonly data = input.required<CollectionValues>();
  readonly collectionConfig = input.required<CollectionConfigDto>();
  readonly hasSudo = input(false);
  readonly permission = inject(PermissionService);
  readonly header = input<'small' | 'large'>('small');
  readonly syncActions = computed(() => {
    const rules = this.collectionConfig().syncQueues ?? [];
    return rules
      .flatMap((rule) => this.toSyncActions(rule))
      .filter((action): action is ResolvedSyncQueueAction => action !== null);
  });

  readonly healthySyncActions = computed(() => {
    const actions = this.syncActions();
    if (actions.length === 0) {
      return actions;
    }

    const health = this.healthStatus.healthSignal();
    if (!health) {
      return [] as ResolvedSyncQueueAction[];
    }

    const syncQueueHealth = health.details?.['syncQueue']?.['queues'] as
      | Record<string, { enabled?: boolean }>
      | undefined;

    if (!syncQueueHealth) {
      return [] as ResolvedSyncQueueAction[];
    }

    return actions.filter(
      (action) => syncQueueHealth[action.queue]?.enabled === true,
    );
  });

  readonly hasSyncQueues = computed(() => {
    const rules = this.collectionConfig().syncQueues ?? [];
    return rules.length > 0;
  });

  readonly syncAvailable = computed(() => {
    return this.healthySyncActions().length > 0;
  });

  sync(action: ResolvedSyncQueueAction, dryRun = false) {
    if (dryRun) {
      return this.callSync(action, true, {
        next: (result) => {
          const count = Array.isArray(result) ? result.length : 0;
          this.openSyncDiagnostic(action, count);
        },
      });
    }

    return this.callSync(action, true, {
      next: (precheck) => {
        if (Array.isArray(precheck) && precheck.length === 0) {
          this.openSnackBar(`${action.label} sync skipped: no targets found`);
          return;
        }

        this.callSync(action, false, 'sync queued');
      },
    });
  }

  private callSync(
    action: ResolvedSyncQueueAction,
    dryRun: boolean,
    handler: { next?: (result: unknown) => void; error?: (err: any) => void } | string,
  ): void {
    this.collectionApi
      .syncCollection(this.collection(), this.data().id, {
        queue: action.queue,
        dryRun,
      })
      .subscribe({
        next: (result) => {
          if (typeof handler === 'string') {
            this.openSnackBar(`${action.label} ${handler}`);
          } else {
            handler.next?.(result);
          }
        },
        error: (err: any) => {
          if (typeof handler === 'string') {
            this.openSnackBar(`${action.label} sync failed: ${err?.statusText ?? 'unknown'}`);
          } else {
            handler.error?.(err);
          }
        },
      });
  }

  isEnabled(requiredEnabledProperty?: string) {
    if (!requiredEnabledProperty) {
      return true;
    }

    return this.getDataValue(requiredEnabledProperty) === true;
  }

  showQueued(statusKey?: string) {
    const status = this.getSyncStatus(statusKey);
    return Boolean(status?.queuedAt && (!status?.syncAt || status?.queuedAt > status?.syncAt));
  }

  lastSyncAt(statusKey?: string): SyncStatusDto['syncAt'] {
    return this.getSyncStatus(statusKey)?.syncAt;
  }

  queuedAt(statusKey?: string): SyncStatusDto['queuedAt'] {
    return this.getSyncStatus(statusKey)?.queuedAt;
  }

  openSyncDetails(template: TemplateRef<unknown>, status?: SyncStatusDto): void {
    if (status?.errorCode || status?.errorMessage) {
      this.dialog.open(template, { width: '600px' });
    }
  }

  private openSnackBar(message: string) {
    const config = new MatSnackBarConfig();
    config.duration = 5000;
    config.verticalPosition = 'bottom';
    this.snackBar.open(message, 'Dismiss', config);
  }

  private toSyncActions(rule: CollectionSyncQueueRuleDto): (ResolvedSyncQueueAction | null)[] {
    const actions: (ResolvedSyncQueueAction | null)[] = [];

    // Handle direct queue rule
    if (rule.queue?.queue) {
      const queueConfig = rule.queue;
      const queueName = queueConfig.queue;
      const label = this.syncQueueConfigRecord[queueName]?.label || queueName;

      actions.push({
        queue: queueName,
        label,
        summary: this.queueSummary(queueName),
        source: 'queue',
        requiredEnabledProperty: queueConfig.requiredEnabledProperty,
        queuedStatusProperty: queueConfig.queuedStatusProperty,
        requires: this.syncQueueConfigRecord[queueName]?.requires,
      });
    }

    // Handle indirect traverse rule
    if (rule.traverse?.queues && rule.traverse.queues.length > 0) {
      const traverseQueues = rule.traverse.queues;

      traverseQueues.forEach((queueName) => {
        const label = this.syncQueueConfigRecord[queueName]?.label || queueName;

        actions.push({
          queue: queueName,
          label,
          summary: this.queueSummary(queueName),
          source: 'traverse',
          traverseSummary: this.summarizeTraverseRule(rule.traverse),
          requires: this.syncQueueConfigRecord[queueName]?.requires,
        });
      });
    }

    return actions;
  }

  queueSummary(queue: string): string {
    return this.syncQueueConfigRecord[queue]?.summary ?? '';
  }

  queueDescriptionLines(queue: string): string[] {
    return this.syncQueueConfigRecord[queue]?.description ?? [];
  }

  private summarizeTraverseRule(
    traverse?: CollectionSyncTraversalRule,
  ): string {
    if (!traverse) {
      return '';
    }

    const direction = traverse.direction;
    const targetCollection = traverse.collection;
    const targetCollectionName =
      this.configRecord[targetCollection]?.name ?? targetCollection;

    return `${targetCollectionName} (${direction})`;
  }

  openQueueHelp(action: ResolvedSyncQueueAction): void {
    this.dialog.open(SyncQueueHelpDialogComponent, {
      width: '600px',
      data: {
        name: action.queue,
        label: action.label,
        summary: action.summary,
        description:
          this.queueDescriptionLines(action.queue).length > 0
            ? this.queueDescriptionLines(action.queue)
            : ['No description is configured for this queue.'],
      },
    });
  }

  private openSyncDiagnostic(
    action: ResolvedSyncQueueAction,
    targetCount: number,
  ): void {
    this.dialog.open(SyncDiagnosticDialogComponent, {
      width: '600px',
      data: {
        label: action.label,
        queue: action.queue,
        summary: action.summary,
        source: action.source,
        traverseSummary: action.traverseSummary,
        targetCount,
      },
    });
  }

  private getDataValue(property: string): unknown {
    return (this.data() as unknown as Record<string, unknown>)[property];
  }

  getSyncStatus(property?: string): SyncStatusDto | undefined {
    if (!property) {
      return undefined;
    }

    const value = this.getDataValue(property);
    if (!value || typeof value !== 'object') {
      return undefined;
    }

    return value as SyncStatusDto;
  }
}
