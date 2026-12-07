import { ProvenanceEmbeddable } from './provenance.embeddable';
import { ProvenanceType } from '../dto/provenance.dto';

/**
 * The provenance record to apply when adding or editing a vertex or edge.
 */
export class ProvenanceOrigin {
  constructor(readonly record: ProvenanceEmbeddable) {}

  static manual(): ProvenanceOrigin {
    return new ProvenanceOrigin(ProvenanceEmbeddable.manual());
  }

  static intention(intentionId: string): ProvenanceOrigin {
    return new ProvenanceOrigin(ProvenanceEmbeddable.intention(intentionId));
  }

  static opensearch(): ProvenanceOrigin {
    return new ProvenanceOrigin(ProvenanceEmbeddable.opensearch());
  }

  static catalog(repository: string, path: string): ProvenanceOrigin {
    return new ProvenanceOrigin(ProvenanceEmbeddable.catalog(repository, path));
  }

  get type(): ProvenanceType {
    return this.record.type;
  }

  get policyRecord() {
    return this.record.policyRecord;
  }

  /**
   * The records to save after applying this update to existing records.
   */
  mergeInto(records: ProvenanceEmbeddable[] | undefined): ProvenanceEmbeddable[] {
    return ProvenanceEmbeddable.merge(records, this.record);
  }
}
