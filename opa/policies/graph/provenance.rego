# METADATA
# scope: package
# title: Graph update provenance
# entrypoint: true
# description: Determines whether an update may modify an item.
# schemas:
#   - input:
#       $schema: http://json-schema.org/draft-07/schema#
#       title: Graph update provenance input
#       type: object
#       required: [update]
#       additionalProperties: false
#       properties:
#         records:
#           description: Existing provenance records; null or omitted when none exist.
#           type: [array, "null"]
#           items:
#             $ref: "#/definitions/provenance"
#         update:
#           description: The incoming provenance record.
#           $ref: "#/definitions/provenance"
#       definitions:
#         provenance:
#           type: object
#           required: [type]
#           properties:
#             type:
#               type: string
#               enum: [manual, intention, catalog, opensearch]
#             repository:
#               description: Catalog repository URL.
#               type: string
#             path:
#               description: Catalog file path relative to the repository root.
#               type: string

package broker.graph.provenance

default allow := false

records := [] if {
	object.get(input, "records", null) == null
} else := value if {
	value := input.records
	is_array(value)
	every record in value {
		is_object(record)
		record.type in {"manual", "intention", "catalog", "opensearch"}
	}
}

allow if {
	records
	input.update.type in {"manual", "intention"}
}

allow if {
	current := records
	input.update.type == "catalog"
	not catalog_conflict(current, input.update)
}

allow if {
	current := records
	input.update.type == "opensearch"
	not has_catalog(current)
}

catalog_conflict(current, _) if {
	some record in current
	record.type == "opensearch"
}

catalog_conflict(current, update) if {
	some record in current
	record.type == "catalog"
	object.get(record, "repository", null) != object.get(update, "repository", null)
}

catalog_conflict(current, update) if {
	some record in current
	record.type == "catalog"
	object.get(record, "path", null) != object.get(update, "path", null)
}

has_catalog(current) if {
	some record in current
	record.type == "catalog"
}
