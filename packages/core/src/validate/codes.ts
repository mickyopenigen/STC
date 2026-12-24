// The single catalogue of diagnostic codes. Later P0 issues add their codes here; each code needs a
// failing fixture under test/fixtures/errors/<CODE>/ and fix + explain text (both enforced by test/codes.test.ts).

export type Severity = 'error' | 'warning' | 'info';
/** apply: blocks a write after ops; validate: `stc validate`; check: `--check` modes. */
export type Gate = 'apply' | 'validate' | 'check';

export interface CodeInfo {
  readonly severity: Severity;
  readonly gates: readonly Gate[];
  readonly description: string;
  /** The generic remedy, one line; a diagnostic's `hint` is the specific one. */
  readonly fix: string;
  /** The long form for `stc explain`: what it means, why STC checks it, how to clear it. */
  readonly explain: string;
}

const ALL: readonly Gate[] = ['apply', 'validate', 'check'];

export const CODES = {
  JSON_PARSE: {
    severity: 'error',
    gates: ALL,
    description: 'The file is not strict JSON (RFC 8259).',
    fix: 'Fix the JSON syntax at the reported line and column.',
    explain:
      'STC reads model, registry and ontology files as strict JSON: no comments, no trailing commas, no single quotes, no NaN or Infinity. ' +
      'A file that does not parse cannot be checked any further, so every other check waits for this one. ' +
      'Go to the reported position, fix the syntax (often a missing comma or an unclosed bracket left by a hand edit or a bad merge), and validate again.',
  },
  JSON_DUPLICATE_KEY: {
    severity: 'error',
    gates: ALL,
    description: 'An object has the same key twice.',
    fix: 'Delete one of the two keys.',
    explain:
      'JSON parsers disagree about a repeated key (most silently keep the last one), so a file with one could mean different things to different tools. ' +
      'STC refuses it rather than guess. Keep the value you meant and delete the other key.',
  },
  FORMAT_VERSION_UNSUPPORTED: {
    severity: 'error',
    gates: ALL,
    description: 'formatVersion has a major version this engine cannot read.',
    fix: 'Use the stc release that reads this formatVersion.',
    explain:
      'formatVersion is <major>.<minor>. A newer minor version only adds optional fields, so this engine reads it; another major version may change meaning, so the engine stops. ' +
      'Install the stc release that wrote the file. Do not edit formatVersion by hand: the content would still be in the other format.',
  },
  SCHEMA_INVALID: {
    severity: 'error',
    gates: ALL,
    description: 'The document does not match its JSON Schema.',
    fix: 'Change the value at the path to match the schema (`stc schema model` prints it).',
    explain:
      'Every document kind has a JSON Schema (model, registry, ontology). A field with the wrong type, a missing required field or an unknown field fails it, and nothing else can be checked reliably until it passes. ' +
      'Read the message for the keyword that failed, compare the value at the path with `stc schema model` (or registry), and correct it. Prefer `stc apply` ops to hand edits: ops are schema-checked before anything is written.',
  },
  ID_FORMAT: {
    severity: 'error',
    gates: ALL,
    description: 'An ID or reference is not <prefix>_<slug> (or <modelId>:<prefix>_<slug>).',
    fix: 'Use <prefix>_<slug> (e.g. obj_customer), or <modelId>:<id> for another model.',
    explain:
      'IDs are the stable identity of every element: diffs, merges and cross-model references all key on them. Each kind has a prefix (obj_, att_, rel_, vvl_, dgm_, lnk_) followed by a lowercase slug, and a reference into another model is <modelId>:<id>. ' +
      'Fix the ID or reference at the path. When creating elements, leave id out of the op and STC derives one from the name.',
  },
  ID_DUPLICATE: {
    severity: 'error',
    gates: ALL,
    description: 'The same ID is used twice in one document.',
    fix: 'Give one of the two elements a new, unused ID.',
    explain:
      'IDs must be unique across a whole document (attribute IDs too, because rules and keys refer to them without their object). Two elements with one ID make every reference to it ambiguous. ' +
      'This usually comes from copy-paste or a merge. Change the ID of the copy and update anything that should point at it.',
  },
  REF_DANGLING: {
    severity: 'error',
    gates: ALL,
    description: 'A local reference (attribute, diagram node, parent code in a code list) points at nothing.',
    fix: 'Point the reference at an element that exists, or remove it.',
    explain:
      'A reference inside the model (partition or cluster column, rule attribute, FK column pin, diagram node or parent code in a code list) names an ID or code the model does not have, usually because the target was removed or renamed by hand. ' +
      'Restore the target or remove the reference. Removing through ops (`stc apply`) prevents this: remove ops refuse while references remain (OP_STILL_REFERENCED).',
  },
  REF_CROSS_UNRESOLVED: {
    severity: 'error',
    gates: ALL,
    description: 'A <modelId>:<id> reference names a model or ID the registry does not have.',
    fix: 'Register the model (`stc registry add`) or correct the ID after the colon.',
    explain:
      'Cross-model references resolve only through the registry (registry.json). This one names a model the registry does not list, or an element that model does not have. ' +
      'Check the spelling, run `stc registry list` to see what is registered, then register the missing model or point the reference at an element that exists.',
  },
  REF_CROSS_NOT_IMPORTED: {
    severity: 'error',
    gates: ALL,
    description: 'A cross-model code list reference is not listed in the model imports.',
    fix: "Add the code list to this model's imports (addImport op).",
    explain:
      'A model declares the shared code lists it uses from other models in its imports section, so the dependency is visible in the file and in reviews. ' +
      'Add an import for that model that names the code list (addImport op), or use a local code list instead.',
  },
  REF_CROSS_UNCHECKED: {
    severity: 'warning',
    gates: ALL,
    description: 'A cross-model reference could not be checked because no registry was given.',
    fix: 'Run again with --registry (or from a directory under registry.json).',
    explain:
      'Without a registry, STC cannot tell whether a <modelId>:<id> reference, or a physical table generated from a registry link, is still correct, so it warns rather than pass it silently. ' +
      'Run the command with --registry, or from inside the directory tree that holds registry.json, to check it fully.',
  },
  VVL_UNKNOWN: {
    severity: 'error',
    gates: ALL,
    description: 'A vvlRef names a code list that does not exist.',
    fix: 'Point vvlRef at an existing code list, add the code list, or unassign it (assignVvl with null).',
    explain:
      'An attribute (or an import) names a code list the model does not have. Generated checks, test data and documentation depend on the code list, so the reference must resolve. ' +
      'Add the code list (addVvl), correct the ID, or unassign it from the attribute (assignVvl with vvlRef null).',
  },
  VVL_CODE_DUPLICATE: {
    severity: 'error',
    gates: ALL,
    description: 'A code list has the same code twice.',
    fix: 'Remove or recode one of the two values.',
    explain:
      'A code is the value stored in the data, so each must be unique within its code list; a duplicate makes checks and lookups ambiguous. ' +
      'Remove the extra value (removeVvlValue) or change its code (updateVvlValue).',
  },
  VVL_CODE_UNKNOWN: {
    severity: 'error',
    gates: ALL,
    description: 'An Expr compares an attribute that has a code list with a code that is not in the list.',
    fix: 'Use a code from the list, or add the code to it.',
    explain:
      'A rule, applicability or derivation compares an attribute that has a code list with a literal that is not in the list, so the condition can never hold for valid data. ' +
      'Usually it is a typo or a code that was removed. Change the literal to an existing code, or add the code to the list (addVvlValue).',
  },
  REL_ENDPOINT_MISSING: {
    severity: 'error',
    gates: ALL,
    description: 'A relationship from/to names an object that does not exist.',
    fix: 'Point the relationship at an existing object, or remove the relationship.',
    explain:
      'Both ends of a relationship must be objects in this model (or, qualified, in a registered model). The named object is missing, typically because a hand edit or merge removed it. ' +
      'Restore the object, repoint the relationship (updateRelationship), or remove it (removeRelationship).',
  },
  REALIZES_TARGET_MISSING: {
    severity: 'error',
    gates: ALL,
    description: 'An object realizes an object that does not exist.',
    fix: 'Point realizes at an existing conceptual object, or remove the entry.',
    explain:
      'realizes links a logical object to the conceptual object it implements, and the named conceptual object is not in the model. ' +
      "Restore it, or change the object's realizes list (updateObject) to name one that exists.",
  },
  FK_ATTRIBUTE_INVALID: {
    severity: 'error',
    gates: ALL,
    description: 'An attribute declared as a relationship FK (fkOf) is on the wrong side, does not match a key the relationship references, has a different physical type, or is declared or pinned twice.',
    fix: "Point fkOf at a key the relationship references, match the key's physical type, or remove the duplicate declaration or pin.",
    explain:
      'An attribute may stand in for one FK column of a local 1:1 or 1:N relationship (fkOf). It must sit on the relationship\'s to object, reference a key the from end actually uses (see fkReferences), ' +
      'have exactly the same physical type as that key (no widening: INT cannot reference BIGINT), and be the only declaration or pin for that column. M:N relationships use a bridge and cannot take declared FK attributes. ' +
      'Fix the fkOf target or the attribute type (updateAttribute), or remove fkOf to let physicalization derive the column.',
  },
  FK_ATTRIBUTE_LOOP: {
    severity: 'warning',
    gates: ALL,
    description: 'Key attributes inherit their value from each other in a loop through fkOf, so no table assigns the value first.',
    fix: 'Remove fkOf from the attribute whose object first assigns the value, or set settings.diagnostics.FK_ATTRIBUTE_LOOP to off if the loop is intended.',
    explain:
      'An inherited key attribute (one with fkOf) takes its value from the key attribute it references, and a chain of them normally ends at an attribute or surrogate key that supplies the value. Here the chain leads back to itself through several attributes. ' +
      'The tables and FKs are still generated correctly, so this is a warning, but it usually means one relationship points the wrong way. An attribute that references itself, as in a self-reference that shares part of the key, is not reported.',
  },
  REALIZES_LAYER_INVALID: {
    severity: 'warning',
    gates: ALL,
    description: 'realizes usually links a logical object to a conceptual one; other layer pairs (e.g. canonical -> mart) are allowed.',
    fix: 'Check the realizes target, or set settings.diagnostics.REALIZES_LAYER_INVALID to off if the pairing is intended.',
    explain:
      'realizes normally traces a logical object to the conceptual object it implements. Other layer pairs are allowed, for example a mart object realizing a canonical one, so this is a warning, not an error. ' +
      'If the target is a mistake, change it (updateObject); if the pairing is deliberate, silence the code in settings.diagnostics.',
  },
  TAG_UNDECLARED: {
    severity: 'warning',
    gates: ALL,
    description: 'An object tag is not in the declared tag list settings.tags.',
    fix: 'Add the tag to settings.tags, change the object tag (updateObject), or set settings.diagnostics.TAG_UNDECLARED to off.',
    explain:
      'Object tags are free-form; diagrams use them as subject areas (a diagram shows the objects carrying any of its tags). A model may declare its tag vocabulary in settings.tags so that a typo does not quietly create a new subject area. ' +
      'Tags never change the physical layer, so an undeclared one is only a warning. Fix the spelling, add the tag to settings.tags, or silence the code in settings.diagnostics.',
  },
  REALIZES_CYCLE: {
    severity: 'error',
    gates: ALL,
    description: 'An object realizes itself, directly or through a chain of local realizes links.',
    fix: 'Remove one realizes link in the loop.',
    explain:
      'realizes forms a trace from implementation to concept, so following it must never return to the starting object. A loop has no concept at its end. ' +
      'Remove one realizes entry in the chain (updateObject). Only local links are followed; a foreign target belongs to its own model.',
  },
  SUPERTYPE_INVALID: {
    severity: 'error',
    gates: ALL,
    description: 'An object supertype names an object that does not exist, or the supertype chain loops back to the object.',
    fix: 'Point supertype at an existing object outside its own subtype chain, or unset it.',
    explain:
      'Subtyping must form a tree: every supertype exists, and following supertypes never returns to the start. A loop has no root table to physicalize, and a missing supertype has nothing to inherit from. ' +
      'Change or unset supertype on one object in the chain (updateObject).',
  },
  LAYER_PHYSICAL_IN_OBJECTS: {
    severity: 'error',
    gates: ALL,
    description: 'objects[].layers contains physical; physical exists only in the generated physical section.',
    fix: 'Remove "physical" from the layers; stc physicalize generates the table.',
    explain:
      'Objects carry the conceptual and logical layers. The physical layer is not authored: stc physicalize generates it into the physical section from the logical objects. ' +
      'Remove "physical" from layers and shape the table through settings and physicalization params instead.',
  },
  REGISTRY_MODEL_MISSING: {
    severity: 'error',
    gates: ALL,
    description: 'A registry link names a model that is not registered.',
    fix: 'Register the model (`stc registry add`) or fix the model ID in the link.',
    explain:
      'A registry link joins objects in two registered models, and one end names a model ID the registry does not list. ' +
      'Register that model with `stc registry add <id> <path>`, or correct the model ID before the colon.',
  },
  REGISTRY_LINK_UNRESOLVED: {
    severity: 'error',
    gates: ALL,
    description: 'A registry link endpoint names an object its model does not have.',
    fix: 'Point the link at an object that exists in that model.',
    explain:
      'The model is registered, but the object after the colon is not in it, usually because it was removed from its model file. ' +
      'Restore the object in its model, or change the link endpoint to one that exists.',
  },
  NAMING_VIOLATION: {
    severity: 'error',
    gates: ['validate', 'check'],
    description: 'A physical name is duplicated, a reserved word or longer than maxLength (settings.namingStandard); reported on the driving logical element.',
    fix: 'Rename the logical element, pin another physical name, or adjust settings.namingStandard.',
    explain:
      'Physical names come from logical names through settings.namingStandard. Names longer than maxLength or equal to a reserved word cannot be used, and table names must be unique in a model, and column names in a table, ignoring case. ' +
      'Foreign key columns that would clash with each other are shared or named from their relationship, and those of an object linked to itself or to its own kind are named from it too, so they only clash when pinned that way; one that clashes with a plain attribute may be that attribute, which the fix declares with fkOf. ' +
      'The diagnostic points at the logical element or pin that produced the name: rename it, pin another physical name in its physicalization params, or adjust the naming standard. A name that only breaks the case is NAMING_STYLE, a warning.',
  },
  NAMING_STYLE: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'A pinned or configured physical name breaks the settings.namingStandard case; it is used as written.',
    fix: 'Let the pinned names follow the logical names: run stc unpin <file>, or STC: Unpin Table and Column Names in VS Code. Or change a name to match the naming case, or set settings.diagnostics.NAMING_STYLE to off.',
    explain:
      'Pinned and configured names (surrogate key, audit and scd2 columns, FK pins, table names) are used exactly as written, even when they break the naming case. ' +
      'That is allowed, so this is a warning: remove the pin so the name is generated from the logical name, change it to match settings.namingStandard.case, or silence the code if the mixed case is deliberate.',
  },
  PHYS_PARAM_INVALID: {
    severity: 'error',
    gates: ['validate', 'check'],
    description: 'Physicalization params or settings cannot be realized (e.g. M:N with explicit pattern fk, unmapped type, pin on a non-key).',
    fix: 'Change the physicalization pattern or params (setPhysicalization), or the setting the message names.',
    explain:
      'A physicalization pattern or param asks for something the engine cannot generate: a param that belongs to another pattern, a pin that does not match what the relationship references, a logical type with no physical type mapping, or a pattern whose prerequisites are missing. ' +
      'The physical layer cannot be regenerated until this is fixed. Follow the hint: usually change the pattern, drop the param, or add the missing setting.',
  },
  PHYS_PARAM_IGNORED: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'A physicalization param does not apply to the chosen pattern (e.g. a relationship tableName without bridge, tableName on a rolled-up kind, discriminatorColumn without subtype.rollup, history on a rolled-up subtype), or a subtype.* pattern is set on an object with no kinds, so generation ignores it.',
    fix: 'Remove the param or change the pattern.',
    explain:
      'Some params only mean something for one pattern: a relationship tableName and to-end FK pins for bridge, discriminatorColumn for subtype.rollup. With another pattern the engine generates the table without them. ' +
      'In the same way subtype.rollup and subtype.split only mean something on an object that has kinds: without any (for example after its last kind was deleted) the object is stored as 1:1, keeping its history and other params. ' +
      'Remove the param (setPhysicalization), or switch to the pattern it belongs to.',
  },
  BUSINESS_KEY_CONFLICT: {
    severity: 'error',
    gates: ALL,
    description: 'A file from before formatVersion 1.8 has an object businessKey that differs from its primary-key attributes, or names an attribute the object does not have.',
    fix: 'Set Key to primary on exactly the attributes you mean as the key, then delete businessKey.',
    explain:
      'Since formatVersion 1.8 an object has one key: its attributes with Key primary are its business (natural) key, and object businessKey is gone. ' +
      'STC upgrades an older file on load: when the object has no primary-key attributes, the businessKey attributes become primary; when they are the same set, businessKey is just dropped. ' +
      'Here the two lists disagree (or businessKey names an attribute the object does not have), so STC cannot tell which key you meant and does not guess. ' +
      'Edit the file: mark the attributes you mean with "keyRole": "primary" and delete businessKey. The next stc write keeps the new form.',
  },
  SCD2_NO_SURROGATE: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'A table with history (physicalization.history) has no surrogate key (surrogate-key strategy none), so it is keyed by its primary-key attributes plus valid-from.',
    fix: 'Set the surrogate-key strategy to identity (a number), uuid or hash, which adds a key column for your load to fill, or set settings.diagnostics.SCD2_NO_SURROGATE to off.',
    explain:
      'History keeps one row per version, so the primary-key attributes (the business key) repeat and cannot be the table key on their own. Without a surrogate key the table is keyed by them plus valid-from. ' +
      'That works, but FKs into the table then reference a repeating key (see SCD2_FK_BUSINESS_KEY). A surrogate key is a column that your load fills with a unique value for each version.',
  },
  SCD2_FK_BUSINESS_KEY: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'An FK references a table with history (physicalization.history) by its primary-key attributes rather than its surrogate key; they repeat across versions, so the FK is not unique on its own.',
    fix: 'Give the table with history a surrogate key (or set fkReferences to surrogateKey), or join on the key attributes with bi-temporal filters on both tables. When the FK is part of the child\'s key, keep it and join on the key plus the version you want.',
    explain:
      'A table with history holds one row per version, so its primary-key attributes (its business key) appear once per version. An FK on them alone matches every version of the row, and Databricks FK constraints expect the referenced columns to be the primary key. ' +
      'A surrogate key is the correct fix. A join on the key attributes still returns the right row when both tables apply the valid-from/valid-to filters, so this is a warning. ' +
      'The exception is an FK that is part of the child\'s own key: a surrogate key names one version and would change with it, so the business key is the right reference. ' +
      'If the child keeps no history, match on the key and pick the current version of the parent, or the one valid on a date; if it does, also filter both tables to the same point in time.',
  },
  TABLE_NO_COLUMNS: {
    severity: 'error',
    gates: ['validate', 'check'],
    description: 'An object has no attributes and gets no columns another way, so its table would have no columns.',
    fix: 'Add an attribute to the object. If it is a kind of another object, set its supertype.',
    explain:
      'A database table needs at least one column, so STC cannot generate a table for an object that has none. You can still save the model and add the attributes later; only validate, physicalize and compile stop. ' +
      'Add an attribute; its name and type can change later. If the object is a kind of another object, set its supertype: with a table per kind, its table then gets the key of that object, even when the kind adds nothing of its own. ' +
      'If the parent is explicitly stored with pattern 1:1, its kinds do not get its key: remove that pattern or set it to subtype.split. ' +
      'An object that is only in the conceptual layer gets no table, so it needs no attributes.',
  },
  TABLE_NO_PRIMARY_KEY: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'An object has no primary-key attribute and no surrogate key, so its table has no primary key.',
    fix: 'Set Key to Primary on the attributes that identify one row, or give the object a surrogate key. Or set settings.diagnostics.TABLE_NO_PRIMARY_KEY to off.',
    explain:
      'Without a primary key nothing in the table tells one row from another, so a load cannot update a row or notice that it loaded one twice, and no other table can reference it. ' +
      'Foreign keys do not count: they point at rows of other tables. The table is still valid, so this is a warning. ' +
      'Set Key to Primary on the attribute, or the set of attributes, that identifies one row. If there is none, give the object a surrogate key, a column that your load fills with a unique value. ' +
      'If the table is meant to have no key, such as a raw log, set settings.diagnostics.TABLE_NO_PRIMARY_KEY to off, which turns the warning off for the whole model. ' +
      'Where a missing key stops STC from generating the tables, for example because a relationship points at the object, you get that error instead.',
  },
  PHYSICAL_DRIFT: {
    severity: 'error',
    gates: ['validate', 'check'],
    description: 'The stored physical section differs from a fresh physicalize run (hand edit or stale).',
    fix: 'Run `stc physicalize <file>`.',
    explain:
      'The physical section is generated from the logical model and must equal what a fresh physicalize run produces. It drifts when the logical model changed without regenerating, or when someone edited physical by hand. ' +
      'Run `stc physicalize` to regenerate it. To change a physical name or type, change the logical model, settings or physicalization params: hand edits to physical are overwritten.',
  },
  PHYSICAL_ENGINE_VERSION: {
    severity: 'warning',
    gates: ['validate', 'check'],
    description: 'Physical content matches but generatedBy.engineVersion differs; stc physicalize refreshes it.',
    fix: 'Run `stc physicalize <file>` to refresh generatedBy.',
    explain:
      'The physical tables are exactly what this engine generates, but another engine version stamped them. The content is fine, so this is only a warning. ' +
      'Run `stc physicalize` to update the stamp, ideally in its own commit so the diff is easy to review.',
  },
  FMT_NOT_CANONICAL: {
    severity: 'warning',
    gates: ['validate'],
    description: 'The file is valid but not in canonical form; re-serializing would change it.',
    fix: 'Let stc rewrite the file: `stc physicalize <file>` for a model, or `stc apply <file>` with an empty op batch.',
    explain:
      'STC writes files in one canonical form: fixed section order, sorted keys, 2-space indent, LF and a trailing newline. That keeps diffs minimal and output byte-identical. ' +
      'A hand edit or another tool left this file valid but formatted differently. Let stc re-serialize it. `stc validate --strict` makes this an error, for CI.',
  },
  MERGE_CONFLICT: {
    severity: 'error',
    gates: ['apply'],
    description: 'A 3-way merge found the same field changed differently, a delete against a modify, or two different reorders; ours was kept.',
    fix: 'Review the field at the path; if theirs should win, apply it with an op.',
    explain:
      'stc merge merges by ID and field. When both sides changed the same field differently, one side deleted what the other modified, or both reordered a list differently, it cannot choose, so it keeps ours and reports the conflict. ' +
      'The merged file is valid. Look at the path, decide which value is right, and apply theirs with an op if it should win.',
  },
  OP_UNKNOWN: {
    severity: 'error',
    gates: ['apply'],
    description: "The op name is not in this document kind's op family.",
    fix: 'Use an op name from `stc schema ops`, on the right kind of file.',
    explain:
      'Each document kind accepts its own op family: model ops for model files, registry ops for registry.json. The op name is not one of them, or belongs to the other kind. ' +
      'Check the spelling against `stc schema ops`, and check that the batch is applied to the right file.',
  },
  OP_TARGET_NOT_FOUND: {
    severity: 'error',
    gates: ['apply'],
    description: 'An op names an id, code or model that does not exist.',
    fix: 'Use an ID that exists (`stc show <file>` lists them), or add the target earlier in the batch.',
    explain:
      'The op updates, moves or removes something by ID or code, and the document has no such element when the op runs. A batch applies in order, so earlier ops in it count. ' +
      'Check the ID with `stc show`, or move the op that creates the target earlier in the batch.',
  },
  OP_ID_TAKEN: {
    severity: 'error',
    gates: ['apply'],
    description: 'An add op names an id, code or model that already exists.',
    fix: 'Choose another ID, or leave id out so STC derives a unique one.',
    explain:
      'IDs are unique and immutable, so an add op cannot reuse one. If you meant to change the existing element, use its update op. ' +
      'Otherwise give a new ID, or omit id and STC derives one from the name, with a numeric suffix on collision.',
  },
  OP_STILL_REFERENCED: {
    severity: 'error',
    gates: ['apply'],
    description: 'A remove op targets something still referenced elsewhere; remove the references first.',
    fix: 'Remove or repoint the references earlier in the same batch, then remove.',
    explain:
      'Removes never cascade silently: the batch must say what happens to every reference, so a review sees it. ' +
      'The message lists where the target is still used. Put ops that remove or repoint those references before the remove op. Where STC can build that batch, the diagnostic carries it as a fix that replaces the failing op.',
  },
  OP_INVALID_INDEX: {
    severity: 'error',
    gates: ['apply'],
    description: 'An op index is outside the target list.',
    fix: 'Use an index in the range the message gives, or leave index out to append.',
    explain:
      'Ops that insert or move by position take an index into the target list as it is when the op runs. The index is negative, not an integer, or past the end. ' +
      'Use a value in the range the message gives, or omit index to append.',
  },
  OP_PHYSICAL_TARGET: {
    severity: 'error',
    gates: ['apply'],
    description: 'An op names a generated physical element (tbl_/col_); edit the logical model and re-run physicalize.',
    fix: 'Target the logical element the table or column realizes, then run stc physicalize.',
    explain:
      'Physical tables and columns (tbl_, col_) are generated by stc physicalize and cannot be edited. ' +
      'Change what drives them instead: the logical element (named by their realizes field), its physicalization params, or the model settings. Then run stc physicalize.',
  },
  DDL_DESTRUCTIVE_CHANGE: {
    severity: 'error',
    gates: ['check'],
    description:
      'An alter-mode DDL compile would drop a table or column, change a column type other than by widening, re-partition a table, or move it to another catalog or schema; refused unless allowDestructive.',
    fix: 'Review the data impact, then compile again with --allow-destructive, or revert the model change.',
    explain:
      'In alter mode the DDL target compares two physical layers and emits ALTER statements. Dropping a table or column, changing a type other than by widening, re-partitioning, or moving a table to another catalog or schema can lose data, so it is refused by default. ' +
      'If the model change is intended, review the data impact and compile again with --allow-destructive; otherwise revert the change that caused it. ' +
      'If the tables are already in the new catalog and schema, pass --catalog and --schema to alter them in place.',
  },
  ALTER_NEEDS_BACKFILL: {
    severity: 'warning',
    gates: ['check'],
    description: 'An alter-mode DDL compile needs data work from you: alter.contract.sql drops data that new columns or tables take over, sets columns NOT NULL, or drops and recreates a table.',
    fix: 'Fill what is listed with your own UPDATE, INSERT or MERGE between alter.expand.sql and alter.contract.sql, or set settings.diagnostics.ALTER_NEEDS_BACKFILL to off.',
    explain:
      'Alter mode writes two files. alter.expand.sql adds every new column as nullable, because Delta rejects NOT NULL in ADD COLUMN and existing rows read a new column as NULL. alter.contract.sql then sets NOT NULL on the columns the model has as NOT NULL. ' +
      'It also drops the columns and tables that the new version replaces, so what is not copied by then is lost. Only your team knows the business rules for the data, so STC never generates the fill. ' +
      'The warning lists, and the header of alter.contract.sql repeats: the columns and new tables that take over from something dropped, whether or not they may be empty (details.replacements in --json); the new NOT NULL columns (details.columns); ' +
      'existing columns that become NOT NULL, which fails while a row has no value (details.tightened); and tables that are dropped and created again empty, whose rows you save first and load afterwards (details.recreated). ' +
      'A dropped column that nothing replaces is not listed here: DDL_DESTRUCTIVE_CHANGE names it. ' +
      'Run alter.expand.sql, fill what is listed with your own UPDATE, INSERT or MERGE, then run alter.contract.sql. Set the code to off once your deploy handles it, or to error to stop the compile.',
  },
  DQ_CHECK_INVALID: {
    severity: 'error',
    gates: ALL,
    description: 'A DQ expectation or scenario cannot be checked as written: an attribute outside its object, inVvl on an attribute without a code list, a missing measure, a temporal check on an object without history, or a bad regex.',
    fix: 'Change the expectation so its attributes, measure and object fit the check kind.',
    explain:
      'Every DQ expectation compiles to a query over the generated data, and every scenario drives what Cogitator generates. ' +
      'Each check kind needs a particular shape: row rules, aggregates, applicableWhen and scenario predicates use attributes of their own object only; inVvl needs an attribute with a vvlRef; sum, avg, min, max and countDistinct need a measure; noOverlap and noGaps need an object with history; a format pattern must be a valid regular expression. ' +
      'Fix the field named in the message, or remove the expectation (removeExpectation).',
  },
  DQ_SCENARIO_UNSATISFIABLE: {
    severity: 'error',
    gates: ALL,
    description: 'No row can match a valid or edge scenario: its predicate contradicts itself, a hard (error) expectation or a model constraint.',
    fix: 'Relax the blocking rule named in the message, change the scenario predicate, or make the scenario kind violation if its rows are meant to break the rule.',
    explain:
      'Cogitator must generate rows for every valid and edge scenario while satisfying every hard expectation and the model (nullability, code lists, min/max, patterns, rules). ' +
      'This scenario asks for rows that a hard rule forbids, or for more rows than a row-count or uniqueness rule allows, so no data can meet its coverage target. STC reports it before any generation and names the blocking rule. ' +
      'If the rows are deliberately bad data, make the scenario kind violation: violation scenarios are generated only on request and are expected to break rules. Otherwise relax the rule or the predicate.',
  },
} as const satisfies Record<string, CodeInfo>;

export type ErrorCode = keyof typeof CODES;

export interface Pos {
  line: number;
  character: number;
}

export interface Diagnostic {
  code: ErrorCode;
  severity: Severity;
  /** JSON pointer into the document ('' = root). */
  path: string;
  objectId: string | null;
  message: string;
  /** The specific remedy for this instance; shells fall back to CODES[code].fix. */
  hint?: string;
  /** Machine-applicable remedies, each applied through the normal validate -> apply path. */
  fixes?: Fix[];
  /** apply only: index of the op that caused it. */
  opIndex?: number;
  /** Set by I/O shells. */
  file?: string;
  /** P1: from the pointer map. */
  range?: { start: Pos; end: Pos };
  /** Code-specific data for tools, e.g. ALTER_NEEDS_BACKFILL `{ columns: [{ table, column }], replacements: [...] }`. */
  details?: Record<string, unknown>;
}

/** settings.diagnostics levels, honoured for warning-class codes only. */
export type DiagnosticLevels = Readonly<Record<string, 'off' | 'warning' | 'error'>>;

/** Drops or re-levels warning-class diagnostics per settings.diagnostics; error-class codes cannot be changed. Idempotent. */
export function withDiagnosticLevels(levels: DiagnosticLevels | undefined, diags: Diagnostic[]): Diagnostic[] {
  if (!levels) return diags;
  return diags.flatMap((d) => {
    const level = CODES[d.code].severity === 'warning' && Object.hasOwn(levels, d.code) ? levels[d.code] : undefined;
    return level === undefined ? [d] : level === 'off' ? [] : [{ ...d, severity: level }];
  });
}

/**
 * Apply `ops` (an op batch for the diagnosed document), then regenerate the physical layer when `physicalize`;
 * with 'required', refuse the whole batch when the physical layer cannot be generated.
 * A fix for an OP_ code includes the failing op and replaces it in its batch; any other fix applies to the document as diagnosed.
 */
export interface Fix {
  title: string;
  ops: object[];
  physicalize?: true | 'required';
}

export function diag(code: ErrorCode, path: string, objectId: string | null, message: string, hint?: string, fixes?: Fix[]): Diagnostic {
  return { code, severity: CODES[code].severity, path, objectId, message, ...(hint ? { hint } : {}), ...(fixes?.length ? { fixes } : {}) };
}

/** RFC 6901 pointer from raw segments. */
export function toPointer(segments: readonly string[]): string {
  return segments.map((s) => '/' + s.replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

export function fromPointer(pointer: string): string[] {
  return pointer === '' ? [] : pointer.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}
