declare const brand: unique symbol

/** A `T` that only the named check produces, so an unchecked value does not fit. */
export type Brand<T, Name extends string> = T & { readonly [brand]: Name }
