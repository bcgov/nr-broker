package broker.graph.provenance_test

import data.broker.graph.provenance

catalog := {"type": "catalog", "repository": "repo", "path": "catalog.yaml"}
manual := {"type": "manual"}
intention := {"type": "intention"}
opensearch := {"type": "opensearch"}

allowed(records, update) := result if {
	result := provenance.allow with input as {"records": records, "update": update}
}

test_manual_and_intention_updates_always_allowed if {
	allowed([catalog, opensearch], manual)
	allowed([catalog, opensearch], intention)
}

test_catalog_update_allows_unmanaged_and_matching_records if {
	provenance.allow with input as {"update": catalog}
	allowed(null, catalog)
	allowed([manual, intention], catalog)
	allowed([manual, catalog], catalog)
}

test_catalog_update_denies_other_automated_sources if {
	allowed([opensearch], catalog) == false
	allowed([manual, opensearch], catalog) == false
	allowed([catalog, {"type": "catalog", "repository": "other", "path": "catalog.yaml"}], catalog) == false
	allowed([{"type": "catalog", "repository": "repo", "path": "other.yaml"}], catalog) == false
}

test_opensearch_update_denies_catalog_provenance if {
	allowed([], opensearch)
	allowed([manual, intention, opensearch], opensearch)
	allowed([manual, catalog], opensearch) == false
}

test_invalid_inputs_do_not_allow_updates if {
	allowed([], {"type": "unknown"}) == false
	allowed("not-an-array", manual) == false
	allowed([null], catalog) == false
	allowed([{"type": "unknown"}], opensearch) == false
}
