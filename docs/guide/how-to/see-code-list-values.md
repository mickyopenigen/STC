# See a code list's values

On the canvas, point at the list's name on the attribute row. A note shows "Allowed values" and the codes. Click it to see the labels and descriptions too.

This works the same for a list that comes from another model.

## All the lists in a model

Press **Code lists** at the top of the canvas. Each list shows its codes, labels, descriptions and status, and under **Used by** the attributes that use it. Lists from other models are under **Imported from other models (read-only)**.

## In a terminal

`stc show` prints the lists a model defines:

<!-- run: sample -->
```console
$ stc show reference/reference.model.json
Reference (reference)
vvl_country  Country: DE, GB, IE, NL
vvl_currency  Currency: EUR, GBP, USD
vvl_product_type  Product type: PERSONAL_LOAN, MORTGAGE, CAR_LOAN, OVERDRAFT
```

For a model that imports a list, it names the list and the model it comes from. Show that model to see the values:

```console
$ stc show product/product.model.json --object obj_account
obj_account  Account  [logical]
  att_account_number  Account number: string  key  required
  att_opened_on  Opened on: date  required
  att_currency  Currency: string  required  values reference:vvl_currency
```

## Related

- [Code lists](../concepts/code-lists.md)
- [Import a code list](../concepts/multiple-models.md#import-a-code-list)
