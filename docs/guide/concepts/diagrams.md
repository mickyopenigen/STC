# Diagrams, layout and tags

A diagram saves where the boxes are, and can show only part of a model. It never changes the tables. A model works without one; you need one to keep positions.

## Keep the layout

Drag a box. If the model has no diagram yet, a bar asks for a name. Keep **Main** or type another, and press **Create diagram**. From then on, positions are saved as you move things.

**Auto-layout** arranges every box and saves the result.

## Show part of a model

Use a tag to group objects, then make a diagram that shows that tag.

1. Open an object and type a tag, such as `lending`, under **Tags**. Do this for each object you want.
2. Press **New diagram** and give it a name.
3. Type the tag in **Only show objects tagged** and press **Create diagram**.

Objects you tag later appear by themselves. A linked object that is not on the diagram shows as a short stub with its name. Click the stub to go to it.

To change a diagram's name or tags, press **Edit diagram**. To switch, use the **Diagram** list. **All objects** shows everything.

In a terminal:

<!-- run: sample -->
<!-- file: ops.json -->
```json
[{ "op": "addDiagram", "name": "Lending only", "tags": ["lending"] }]
```

```console
$ stc set product/product.model.json Loan tags=lending
Updated tags on Loan.
$ stc apply product/product.model.json ops.json
1 op(s) applied.
```

There is no button to delete a diagram. Use a `removeDiagram` op with its ID:

<!-- file: ops.json -->
```json
[{ "op": "removeDiagram", "id": "dgm_lending_only" }]
```

```console
$ stc apply product/product.model.json ops.json
1 op(s) applied.
```

## Find an object

- Press `/` or Ctrl+F, type part of the name and press Enter.
- Click an object to dim everything that is not linked to it. **Connection depth** sets how many links away to include.
- Press **Landscape** to see [all the models](multiple-models.md) at once.
