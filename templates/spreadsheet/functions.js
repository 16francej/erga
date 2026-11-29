// This spreadsheet's own functions. Each function that this file exports works in every cell, as a built-in one does:
// =WITH_TAX(B2). Names are not case-sensitive in a cell. A function here with a built-in name takes its place.
//
// Arguments: a cell gives its value: a number, a text, true or false, or null if it is empty. A date is a number, the
// days since 1899-12-30, as in Excel: new Date((days - 25569) * 864e5) is its date. A range gives a list: one row or
// one column is a plain list ([4.5, 1.25, 3]); a block is a list of rows ([[1, 2], [3, 4]]).
//
// Results: a value. Or a table, which fills the cells to the right and below the formula: a list of rows, a plain
// list (one column), or a list of objects (their keys make the header row). A function may be async (a fetch): the
// cell shows "…" until the answer comes.

/** A price with sales tax: =WITH_TAX(B2), or =WITH_TAX(B2, 20%). */
export function WITH_TAX(amount, rate = 0.0875) {
  return amount * (1 + rate);
}
