#set document(title: "Sample Article", author: "Sample Author")
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")

= Introduction <sec-intro>
This is a short sample article demonstrating headings, mathematics, a table,
a list, and cross-references. @sec-results summarises the computed values
derived from @eq-series.

== Notation
Consider the partial sum of a geometric series:
$ S_n = sum_(k=0)^n r^k = (1 - r^(n+1)) / (1 - r), quad r != 1. $ <eq-series>

= Results <sec-results>
Key properties observed in this example:
- Convergence holds whenever $|r| < 1$.
- @tab-values lists sample partial sums for $r = 1/2$.

#figure(
  table(
    columns: 2,
    align: right,
    [$n$], [$S_n$],
    [0], [1.000],
    [1], [1.500],
    [2], [1.750],
    [3], [1.875],
  ),
  caption: [Partial sums for $r = 1/2$.],
) <tab-values>
