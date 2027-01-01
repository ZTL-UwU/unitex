// SPDX-License-Identifier: GPL-2.0-or-later
// Included once from equivalents.c. Changed by unitex on 2026-12-31.
// Flags: 1 needs the incoming value, 2 replaced at page end, 4 changed digest,
// 8 always compare, bits 16..31 incoming input-line levels depended on.
unsigned char *record_flags;
static int *ids, used;
static uint64_t *previous;
/* Bit zero comes from an earlier page, bits 1 to 14 from input levels. Bit
   15 marks a macro defined with a literal \the\inputlineno in its body. */
#define LINE_LITERAL 0x8000u
static uint16_t *line_taint;
static uint8_t *obj_taint;
static uint16_t *save_line_taint;
static uint8_t *save_obj_taint;
/* Zero also describes a save that predates this page. */
enum { earlier_page, incoming, assigned_here };
static uint8_t *save_origin;
/* The slot is already in ids, but its incoming binding is back in scope.
   Keep the fast read path cold until the next observation or assignment. */
#define RESTORED 32
static int *taint_ids, taint_used;
static unsigned char *line_flags, *line_seen;
static uint64_t *prev_line_digest;
static int prev_in_open = -1, max_line_touched = -1;
static int saved_line_read, saved_line_seen;
static uint64_t prev_saved_line_digest;
static unsigned char pdf_counter_flags[7], pdf_counter_seen[7];
static uint64_t prev_pdf_counter[7];
static int pdf_obj_layout_read, pdf_layout_seen;
static uint64_t prev_pdf_layout;
static int page_start_obj_ptr;
static unsigned char *image_reads;
static int image_cap;
static uint64_t *obj_content;
static int obj_content_cap;
static uint64_t annot_layout_digest;
static uint64_t pdf_final_history = 1469598103934665603ULL;
int record_test_depth, record_log_depth, record_aux_depth, record_aux_fd;
int record_csname_depth, record_lhs_depth;
int record_effect_depth, record_resource_index;
static uint64_t pdf_mapping_history = 1469598103934665603ULL;
static int pdf_final_read;
static int record_edef_depth;
static uint16_t edef_line_stack[64];
static uint8_t edef_obj_stack[64];
static int edef_line_literal;
static int ifx_scanning, ifx_line_reads;
static uint16_t ifx_lines;
int record_confined_scan, record_confined_fetch, record_the_direct;
static int line_literal_read;
int pending_obj_macro;
halfword in_obj_macro_token_list;
/* Entries point into the TeX string pool only until host_event returns. */
typedef struct {
  unsigned slot, flags;
  uint64_t value;
  const char *name;
  unsigned length;
} record_entry;
static record_entry *entries;
static int count;
int host_pages;
unsigned host_risks;
int host_errors; // reported so far in this run
extern void host_event(int, const void *, int, int, int, int, int);

void record_refusal(void) { host_risks |= risk_lua_refused; }

static void record_errors(void) {
  if (history >= error_message_issued)
    host_risks |= risk_error;
}

void record_final_risks(void) {
  record_errors();
  host_event(13, NULL, 0, host_risks, host_errors, 0, 0);
}
extern int host_recording(void);

void record_missing(const unsigned char *s, int n) {
  if (record_flags)
    host_event(1, s, n, 0, 0, 0, 0);
}

void record_callback(const char *s, int kind) {
  host_risks |= 2;
  host_event(2, s, strlen(s), kind, 0, 0, 0);
}

void host_shipout(void) {
  /* Include buffered auxiliary writes even when the page came from a
     nested interpreter. Only the outer command is resumable. */
  fflush(NULL);
  host_event(3, NULL, 0, total_pages, 0, 0, 0);
  host_pages++;
  host_wait |= 16;
}
static int record_active;
void record_touch(int p, int f) {
  if (!record_active)
    return;
  unsigned char flags = record_flags[p];
  /* Once replaced, neither another read nor a write needs the old value.
     Avoid dirtying the same slot again on every assignment. */
  if (flags & 2)
    return;
  if (!(flags & (1 | RESTORED)))
    ids[used++] = p;
  if (flags & RESTORED) {
    flags &= ~RESTORED;
    if (!line_taint[p] && !obj_taint[p])
      flags &= ~128;
  }
  record_flags[p] = flags | f;
}

static void add_aux_line_read(int level, int fd) {
  /* The descriptor may close or be reused before the next shipout. */
  host_event(11, NULL, 0, level, fd, 0, 0);
}

static void record_line_mask_page(uint16_t mask) {
  mask &= ~LINE_LITERAL;
  for (int k = 0; mask && k <= max_in_open; ++k, mask >>= 1) {
    if (mask & 1) {
      line_flags[k] |= 1;
      if (k > max_line_touched)
        max_line_touched = k;
    }
  }
}

static void record_line_mask_aux(uint16_t mask, int fd) {
  mask &= ~LINE_LITERAL;
  /* A restored macro need not refer to a still-open input. */
  if (mask & 1) {
    record_line_mask_page(mask);
    return;
  }
  for (int k = 0; mask && k <= max_in_open; ++k, mask >>= 1) {
    if (mask & 1)
      add_aux_line_read(k, fd);
  }
}

static void set_slot_taint(int p, uint16_t lmask, uint8_t omask) {
  if (!record_flags || p <= 0 || p > eqtb_top)
    return;
  if (lmask && !(record_flags[p] & 16)) {
    record_flags[p] |= 16;
    taint_ids[taint_used++] = p;
  }
  line_taint[p] = lmask;
  obj_taint[p] = omask;
  if (lmask || omask)
    record_flags[p] |= 128;
  else
    record_flags[p] &= ~128;
}

void record_clear_taint(int p) {
  if (!record_flags || p <= 0 || p > eqtb_top)
    return;
  line_taint[p] = 0;
  obj_taint[p] = 0;
  record_flags[p] &= ~128;
}

void record_save_taint(int sp, int p) {
  if (!record_flags || sp < 0 || sp >= save_size)
    return;
  if (p > 0 && p <= eqtb_top) {
    save_origin[sp] = record_flags[p] & 2 ? assigned_here : incoming;
    save_line_taint[sp] = line_taint[p];
    save_obj_taint[sp] = obj_taint[p];
  } else {
    save_line_taint[sp] = 0;
    save_obj_taint[sp] = 0;
  }
}

void record_clear_save_taint(int sp) {
  if (!record_flags || sp < 0 || sp >= save_size)
    return;
  save_origin[sp] = earlier_page;
  save_line_taint[sp] = 0;
  save_obj_taint[sp] = 0;
}

void record_restore_taint(int sp, int p) {
  if (!record_flags || sp < 0 || sp >= save_size)
    return;
  uint16_t lm = save_line_taint[sp];
  uint8_t om = save_obj_taint[sp];
  int origin = save_origin[sp];
  record_clear_save_taint(sp);
  set_slot_taint(p, lm, om);
  if (origin == incoming) {
    record_flags[p] &= ~2;
    if (!(record_flags[p] & 1))
      record_flags[p] |= RESTORED | 128;
  } else {
    record_touch(p, 2);
  }
}

/* A number read while expanding a write, a message or an \edef stays
   confined to its text only if the digits go straight into it. That needs
   the outermost scan itself to fetch \the\inputlineno, or a macro of
   plain characters. Anywhere else, such as after \expandafter or in
   \expanded, a macro or a test can take the digits and choose what to
   run. The old run cannot show the effects of a branch it skipped. */
void record_line_read(int direct_only) {
  int literal = line_literal_read;
  line_literal_read = 0;
  if (!record_active)
    return;
  int k = in_open;
  if (k < 0 || k > max_in_open || (line_flags[k] & 2))
    return;
  if (direct_only || !literal || record_effect_depth || record_csname_depth ||
      record_test_depth || k >= 15 || k == 0 || record_edef_depth > 64) {
    line_flags[k] |= 1;
    if (k > max_line_touched)
      max_line_touched = k;
  } else if (record_log_depth) {
    return;
  } else if (record_edef_depth > 0) {
    edef_line_stack[record_edef_depth - 1] |= (uint16_t)(1u << k);
  } else if (record_aux_depth > 0) {
    add_aux_line_read(k, record_aux_fd);
  } else {
    line_flags[k] |= 1;
    if (k > max_line_touched)
      max_line_touched = k;
  }
}

void record_line_reset(int k) {
  if (!record_active || k < 0 || k > max_in_open)
    return;
  line_flags[k] |= 2;
  if (k > max_line_touched)
    max_line_touched = k;
}

void record_saved_line_read(void) {
  if (!record_active)
    return;
  saved_line_read = 1;
  record_line_read(1);
}

void record_pdf_obj_layout_read(void) {
  if (!record_active)
    return;
  pdf_obj_layout_read = 1;
}

// The image dictionary index is stable when unrelated objects move.
// Compare an old numeric handle only with its own binding.
void record_image_use(int k) {
  if (!record_active || k <= 0 || k > page_start_obj_ptr)
    return;
  if (k >= image_cap) {
    int cap = 2 * (k + 1);
    image_reads = xrealloc(image_reads, cap);
    memset(image_reads + image_cap, 0, cap - image_cap);
    image_cap = cap;
  }
  image_reads[k] = 1;
}

void record_pdf_obj_use(int k) {
  if (!record_active)
    return;
  if (k <= page_start_obj_ptr)
    pdf_obj_layout_read = 1;
}

void record_pdf_counter_write(int c) {
  if (!record_active || c < 0 || c >= 7)
    return;
  pdf_counter_flags[c] |= 2;
}

void record_pdf_counter_read(int c) {
  if (!record_active || c < 0 || c >= 7)
    return;
  if (!(pdf_counter_flags[c] & 2))
    pdf_counter_flags[c] |= 1;
  if (c <= 4) {
    if (!record_effect_depth && record_log_depth && !record_test_depth &&
        !record_csname_depth)
      return;
    if (record_resource_index == c + 1 && !record_test_depth &&
        !record_csname_depth && !record_edef_depth)
      return;
    if (!record_effect_depth && c >= 3 && record_edef_depth > 0 &&
        record_edef_depth <= 64 && !record_test_depth && !record_csname_depth &&
        (pdf_counter_flags[c] & 2)) {
      edef_obj_stack[record_edef_depth - 1] |= 1u << c;
      return;
    }
    pdf_obj_layout_read = 1;
  }
}

void record_edef_begin(void) {
  record_confined_scan = 1;
  if (!record_active)
    return;
  if (record_edef_depth < 64) {
    edef_line_stack[record_edef_depth] = 0;
    edef_obj_stack[record_edef_depth] = 0;
  }
  if (!record_edef_depth)
    edef_line_literal = 0;
  record_edef_depth++;
}

/* An \edef copies the digits of a direct \the\inputlineno into its body
   without scanning them again. No macro can take them away, unlike digits
   that an \expandafter produced. If nothing before them in this body
   depended on a line, the body is nonempty for every line number. */
void record_line_literal(void) {
  line_literal_read = 1;
  if (record_active && record_edef_depth == 1 && !record_effect_depth &&
      !edef_line_stack[0])
    edef_line_literal = 1;
}

static long long parse_resource_wrapper_val(halfword ref_count) {
  if (!ref_count)
    return -1;
  halfword r = token_link(ref_count);
  if (!r || token_info(r) != end_match_token)
    return -1;
  r = token_link(r);
  if (!r)
    return -1;
  int t = token_info(r);
  if (t < cs_token_flag)
    return -1;
  int cs = t - cs_token_flag;
  if (cs <= 0 || cs > eqtb_top)
    return -1;
  if (eq_type_field(eqtb[cs]) != extension_cmd)
    return -1;
  int sub = equiv_field(eqtb[cs]);
  if (sub != use_image_resource_code && sub != use_box_resource_code)
    return -1;
  r = token_link(r);
  if (!r)
    return -1;
  long long val = 0;
  while (r) {
    int d = token_info(r);
    if (d < other_token + '0' || d > other_token + '9')
      return -1;
    val = val * 10 + (d - (other_token + '0'));
    if (val > 2000000000LL)
      return -1;
    r = token_link(r);
  }
  return val;
}

static int is_fresh_resource_wrapper(halfword ref_count, unsigned mask) {
  long long val = parse_resource_wrapper_val(ref_count);
  if (val <= page_start_obj_ptr)
    return 0;
  int cs = token_info(token_link(token_link(ref_count))) - cs_token_flag;
  if (equiv_field(eqtb[cs]) == use_image_resource_code)
    return mask == (1u << 4) && val == last_saved_image_index;
  return mask == (1u << 3) && val == last_saved_box_index;
}

void record_edef_end(int p, int ref_count) {
  if (!record_active || record_edef_depth <= 0)
    return;
  record_edef_depth--;
  if (record_edef_depth >= 64) {
    pdf_obj_layout_read = 1;
    return;
  }
  uint16_t lmask = edef_line_stack[record_edef_depth];
  uint8_t omask = edef_obj_stack[record_edef_depth];
  if (omask) {
    if (!is_fresh_resource_wrapper(ref_count, omask)) {
      pdf_obj_layout_read = 1;
      omask = 0;
    }
  }
  if (lmask && !record_edef_depth && edef_line_literal)
    lmask |= LINE_LITERAL;
  if (lmask || omask)
    set_slot_taint(p, lmask, omask);
}

void record_let_done(int dst, int src) {
  if (!record_active)
    return;
  if (pending_obj_macro == src)
    pending_obj_macro = 0;
  if (src > 0 && src <= eqtb_top && (line_taint[src] || obj_taint[src]))
    set_slot_taint(dst, line_taint[src], obj_taint[src]);
}

void record_get_next_done(int cs) {
  if (!record_active)
    return;
  /* A negative slot was fetched during this get_next. A positive slot
     survived another token without a recognized use. */
  if (pending_obj_macro > 0) {
    pdf_obj_layout_read = 1;
    pending_obj_macro = 0;
  } else if (pending_obj_macro < 0) {
    pending_obj_macro = -pending_obj_macro;
    if (pending_obj_macro != cs) {
      pdf_obj_layout_read = 1;
      pending_obj_macro = 0;
    }
  }
  if (in_obj_macro_token_list && istate == token_list &&
      istart == in_obj_macro_token_list) {
    int is_prim =
        (cur_cmd == extension_cmd && (cur_chr == use_image_resource_code ||
                                      cur_chr == use_box_resource_code));
    if (!is_prim) {
      pdf_obj_layout_read = 1;
      in_obj_macro_token_list = 0;
    }
  }
}

void record_macro_call(int cs, int ref_count) {
  if (!record_active)
    return;
  if (pending_obj_macro && pending_obj_macro == cs) {
    pending_obj_macro = 0;
    if (record_edef_depth == 0 && record_aux_depth == 0 &&
        record_csname_depth == 0 && record_log_depth == 0) {
      long long v = parse_resource_wrapper_val(ref_count);
      if (v > 0 && !in_obj_macro_token_list) {
        in_obj_macro_token_list = ref_count;
      } else {
        pdf_obj_layout_read = 1;
      }
    } else {
      pdf_obj_layout_read = 1;
    }
  }
}

/* The primitive itself reached the backend, with precisely its own
   wrapper digits next. A macro stealing those digits never gets here. */
int record_resource_wrapper(void) {
  int list = in_obj_macro_token_list;
  if (!list || istate != token_list || istart != list ||
      iloc != token_link(token_link(token_link(list))))
    return 0;
  in_obj_macro_token_list = 0;
  return (int)parse_resource_wrapper_val(list);
}

void record_tokenlist_end(int start) {
  if (in_obj_macro_token_list && start == in_obj_macro_token_list) {
    in_obj_macro_token_list = 0;
  }
}

static int has_line_literal(int cs) {
  return cs > 0 && cs <= eqtb_top && (line_taint[cs] & LINE_LITERAL);
}

static int is_empty_macro(int cs) {
  if (cs <= 0 || cs > eqtb_top || line_taint[cs])
    return 0;
  halfword body = token_link(equiv_field(eqtb[cs]));
  return body && token_info(body) == end_match_token && !token_link(body);
}

/* Hold back the line reads of both operands until both are known. */
void record_ifx_begin(void) {
  if (!record_active)
    return;
  /* A callback in get_next can start another comparison. */
  if (ifx_scanning)
    record_line_mask_page(ifx_lines);
  ifx_scanning = 1;
  ifx_line_reads = 0;
  ifx_lines = 0;
}

void record_ifx_done(int cs1, int cs2, int both_macros) {
  if (!record_active)
    return;
  /* A body holding a literal line number never equals an empty one, so the
     result does not depend on the line. Every other comparison does. */
  if (!(both_macros && ifx_line_reads == 1 &&
        ((has_line_literal(cs1) && is_empty_macro(cs2)) ||
         (has_line_literal(cs2) && is_empty_macro(cs1)))))
    record_line_mask_page(ifx_lines);
  ifx_scanning = 0;
  ifx_line_reads = 0;
  ifx_lines = 0;
  if (pending_obj_macro &&
      (pending_obj_macro == cs1 || pending_obj_macro == cs2))
    pending_obj_macro = 0;
  if (both_macros && ((cs1 > 0 && cs1 <= eqtb_top && obj_taint[cs1]) ||
                      (cs2 > 0 && cs2 <= eqtb_top && obj_taint[cs2])))
    pdf_obj_layout_read = 1;
}

static int is_plain_macro(int p) {
  if (eq_type_field(eqtb[p]) < call_cmd)
    return 0;
  halfword r = token_link(equiv_field(eqtb[p]));
  if (!r || token_info(r) != end_match_token)
    return 0;
  while ((r = token_link(r))) {
    int cmd = token_cmd(token_info(r));
    if (token_info(r) >= cs_token_flag ||
        (cmd != spacer_cmd && cmd != letter_cmd && cmd != other_char_cmd))
      return 0;
  }
  return 1;
}

void record_read_hit(int p, int fetch) {
  if (!record_active)
    return;
  if (!(record_flags[p] & 3))
    record_touch(p, 1);
  /* During macro argument matching, TeX copies unexpanded tokens. */
  if (record_lhs_depth > 0 || (fetch && scanner_status == matching))
    return;
  if (line_taint[p]) {
    if (ifx_scanning && fetch) {
      ifx_line_reads++;
      ifx_lines |= line_taint[p];
    } else if (!fetch || !record_confined_fetch || !is_plain_macro(p) ||
               record_effect_depth || record_csname_depth || record_test_depth ||
        record_edef_depth > 64) {
      record_line_mask_page(line_taint[p]);
    } else if (record_log_depth) {
      /* log/terminal only */
    } else if (record_edef_depth > 0 && record_edef_depth <= 64) {
      edef_line_stack[record_edef_depth - 1] |= line_taint[p] & ~LINE_LITERAL;
    } else if (record_aux_depth > 0) {
      record_line_mask_aux(line_taint[p], record_aux_fd);
    } else {
      record_line_mask_page(line_taint[p]);
    }
  }
  if (obj_taint[p]) {
    if (!fetch || pending_obj_macro)
      pdf_obj_layout_read = 1;
    if (fetch)
      pending_obj_macro = -p;
  }
}

static uint64_t digest;
static void mix64(uint64_t v) {
  digest = (digest ^ v) * 1099511628211ULL;
  digest ^= digest >> 31;
}
void record_word(int value) { mix64(value); }
void record_digest(uint64_t value) { mix64(value); }

/* Goes on with a digest that is kept outside of a record. */
uint64_t record_mix(uint64_t before, const char *s, size_t n) {
  digest = before;
  for (size_t i = 0; i < n; i++)
    mix64((unsigned char)s[i]);
  return digest;
}

void record_string(const char *s) {
  if (s)
    while (*s)
      mix64((unsigned char)*s++);
  mix64(s ? -1 : -2);
}

static void string_value(int s) {
  if (s < STRING_OFFSET) {
    mix64(s);
    return;
  }
  mix64(str_length(s));
  for (int i = 0; i < str_length(s); ++i)
    mix64(str_string(s)[i]);
}
static int is_name(int p) {
  return (p >= hash_base && p < frozen_control_sequence) || p > eqtb_size;
}
/* Map operations depend on order, including replacement/removal. The
   host verifies the contents of map files separately. */
void record_map_item(const char *item, int type) {
  if (!record_active)
    return;
  digest = pdf_mapping_history;
  mix64(type);
  record_string(item);
  pdf_mapping_history = digest;
}

void record_glyph_mapping(int glyph, int unicode) {
  if (!record_active)
    return;
  digest = pdf_mapping_history;
  mix64(-1);
  string_value(glyph);
  string_value(unicode);
  pdf_mapping_history = digest;
}

void record_include_char(int font_id, int code) {
  if (!record_active)
    return;
  digest = pdf_final_history;
  mix64(-1);
  mix64(font_id);
  mix64(code);
  pdf_final_history = digest;
}

void record_pdf_final_read(void) {
  if (record_active)
    pdf_final_read = 1;
}

static void identity(int p) {
  if (is_name(p))
    string_value(cs_text(p));
  else
    mix64(p);
}
static void tokens(int p) {
  while (p) {
    int t = token_info(p);
    if (t >= cs_token_flag) {
      mix64(cs_token_flag);
      identity(t - cs_token_flag);
    } else
      mix64(t);
    p = token_link(p);
  }
  mix64(-1);
}
static void toks_value(int p) {
  mix64(!!p);
  if (p)
    tokens(token_link(p));
}
static void glue_value(int p) {
  if (!p)
    return;
  mix64(width(p));
  mix64(stretch(p));
  mix64(shrink(p));
  mix64(stretch_order(p));
  mix64(shrink_order(p));
}
static uint64_t links;

/* Lua can set what a list leads to. One that is broken, never ends or is too
   deep would hang the run here, where nothing can interrupt it. A record visits
   far fewer nodes than this unless it goes in circles. */
static int nodes_left;
enum { max_node_depth = 1000, max_user_depth = 64 };

/* `valid_node`, but in this file, because it runs for every node. */
static inline int is_node(int p) {
  extern char *varmem_sizes;
  return p > 0 && p < var_mem_max && varmem_sizes[p] > 0;
}

static void begin_nodes(void) {
  nodes_left = host_risks & risk_user_node ? 0
               : var_mem_max < INT_MAX / 4 ? 4 * var_mem_max
                                           : INT_MAX;
}

/* No later record counts, so nothing more is compared. */
static void broken_nodes(void) {
  host_risks |= risk_user_node;
  nodes_left = 0;
}

static void attributes(int p) {
  if (!p)
    return;
  if (!is_node(p) || type(p) != attribute_list_node) {
    broken_nodes();
    return;
  }
  int left = var_mem_max;
  for (int a = vlink(p); a; a = vlink(a)) {
    if (left-- == 0 || !is_node(a) || type(a) != attribute_node) {
      broken_nodes();
      return;
    }
    mix64(attribute_id(a));
    mix64(attribute_value(a));
  }
}

static void store_obj_content(int k, uint64_t d) {
  if (k <= 0)
    return;
  if (k >= obj_content_cap) {
    int next = obj_content_cap ? obj_content_cap * 2 : 256;
    while (next <= k)
      next *= 2;
    obj_content = xrealloc(obj_content, next * sizeof(uint64_t));
    memset(obj_content + obj_content_cap, 0,
           (next - obj_content_cap) * sizeof(uint64_t));
    obj_content_cap = next;
  }
  obj_content[k] = d;
}

static uint64_t get_obj_content(int k) {
  return (k > 0 && k < obj_content_cap) ? obj_content[k] : 0;
}

/* Whether the fields of an action fit together. Lua can set each of them, also
   a number where the others announce tokens. */
static int is_tokens(int p) { return p >= 0 && p <= (int)fix_mem_end; }
static int is_action(int a) {
  if (!is_node(a) || type(a) != whatsit_node || subtype(a) != pdf_action_node)
    return 0;
  int kind = pdf_action_type(a), named = pdf_action_named_id(a);
  return is_tokens(pdf_action_file(a)) && is_tokens(pdf_action_tokens(a)) &&
         (!(named & 1) ||
          (is_tokens(pdf_action_id(a)) &&
           (kind == pdf_action_goto || kind == pdf_action_thread))) &&
         (named & 2 ? is_tokens(pdf_action_struct_id(a))
                    : !pdf_action_file(a) || !pdf_action_struct_id(a));
}

static void action_value(int a) {
  mix64(!!a);
  if (!a)
    return;
  if (!is_action(a)) {
    broken_nodes();
    return;
  }
  mix64(pdf_action_type(a));
  mix64(pdf_action_new_window(a));
  mix64(pdf_action_named_id(a));
  if (pdf_action_named_id(a) & 1)
    toks_value(pdf_action_id(a));
  else
    mix64(pdf_action_id(a));
  if (pdf_action_named_id(a) & 2)
    toks_value(pdf_action_struct_id(a));
  else
    mix64(pdf_action_struct_id(a));
  toks_value(pdf_action_file(a));
  toks_value(pdf_action_tokens(a));
}

void record_action(int a) {
  digest = links;
  action_value(a);
  links = digest;
}

void record_outline(int title, int target, int children, int attr, int action) {
  digest = pdf_final_history;
  mix64(1);
  toks_value(title);
  mix64(target);
  action_value(action);
  mix64(children);
  toks_value(attr);
  pdf_final_history = digest;
  if (target)
    host_risks |= 8; /* useobjnum can point at arbitrary PDF */
}

void record_openaction(int a) {
  digest = pdf_final_history;
  mix64(2);
  action_value(a);
  pdf_final_history = digest;
}

static void send_tokens(int kind, int p, int x, int y, int w, int h) {
  int length;
  char *s = tokenlist_to_cstring(p, true, &length);
  host_event(kind, s, length, x, y, w, h);
  xfree(s);
}

/* Adds text and tokens to what `send_action` sends. */
static char *action_text;
static size_t action_size;
static void add_bytes(const char *s, size_t n) {
  action_text = xrealloc(action_text, action_size + n + 1);
  memcpy(action_text + action_size, s, n);
  action_size += n;
}
static void add_text(const char *s) { add_bytes(s, strlen(s)); }
static void add_number(int n) {
  char s[16];
  snprintf(s, sizeof s, "%d", n);
  add_text(s);
}
/* Those that LuaTeX writes into the PDF as they are can refer to an object. The
   host checks them. In a string they can't. */
static void add_tokens(int p, int is_raw) {
  int length;
  char *s = tokenlist_to_cstring(p, true, &length);
  add_text("{");
  if (s)
    add_bytes(s, length); /* it can have a zero */
  add_text("}");
  if (s && is_raw)
    host_event(15, s, length, 0, 0, 0, 0);
  xfree(s);
}

/* A link to another file, a page or a number, as TeX reads it. */
static void send_action(int a, int x, int y, int w, int h) {
  int file = pdf_action_file(a), structure = pdf_action_struct_id(a);
  action_size = 0;
  add_text("goto");
  if (file) {
    add_text(" file");
    add_tokens(file, 0);
  }
  if (structure) {
    add_text(" struct ");
    if (file)
      add_tokens(structure, 1);
    else if (pdf_action_named_id(a) & 2) {
      add_text("name");
      add_tokens(structure, 0);
    } else {
      add_text("num ");
      add_number(structure);
    }
  }
  if (pdf_action_type(a) == pdf_action_page) {
    add_text(" page ");
    add_number(pdf_action_id(a));
    add_text(" ");
    add_tokens(pdf_action_tokens(a), 1);
  } else if (pdf_action_named_id(a) & 1) {
    add_text(" name");
    add_tokens(pdf_action_id(a), 0);
  } else {
    add_text(" num ");
    add_number(pdf_action_id(a));
  }
  if (pdf_action_new_window(a) == pdf_window_new)
    add_text(" newwindow");
  else if (pdf_action_new_window(a) != pdf_window_notset)
    add_text(" nonewwindow");
  host_event(14, action_text, action_size, x, y, w, h);
}

void record_link(int p) {
  int a = pdf_link_action(p), m = pdf_ann_margin(p);
  int x = pdf_ann_left(p), y = pdf_ann_top(p);
  int dx = pdf_ann_right(p) - x, dy = y - pdf_ann_bottom(p);
  int top = static_pdf->page_size.v - y;
  if (dx < 0) {
    x += dx;
    dx = -dx;
  }
  if (dy < 0) {
    top += dy;
    dy = -dy;
  }
  if (!is_action(a))
    broken_nodes();
  else if (pdf_action_type(a) == pdf_action_goto && !pdf_action_file(a) &&
           (pdf_action_named_id(a) & 1))
    send_tokens(4, pdf_action_id(a), x - m, top - m, dx + 2 * m, dy + 2 * m);
  else if (pdf_action_type(a) == pdf_action_user)
    send_tokens(5, pdf_action_tokens(a), x - m, top - m, dx + 2 * m,
                dy + 2 * m);
  else if (pdf_action_type(a) == pdf_action_goto ||
           pdf_action_type(a) == pdf_action_page)
    send_action(a, x - m, top - m, dx + 2 * m, dy + 2 * m);
  else
    host_risks |= 8; /* a thread */
}

static void destination_value(int p) {
  mix64(pdf_dest_type(p));
  mix64(pdf_dest_named_id(p));
  mix64(pdf_dest_objnum(p));
  mix64(pdf_dest_xyz_zoom(p));
  if (pdf_dest_named_id(p))
    toks_value(pdf_dest_id(p));
  else
    mix64(pdf_dest_id(p));
}

void record_destination(int p) {
  digest = links;
  destination_value(p);
  links = digest;
  if (pdf_dest_named_id(p) && !pdf_dest_objnum(p)) {
    int t = pdf_dest_type(p);
    int x = t == pdf_dest_xyz ? pdf_ann_left(p) : 0;
    int y = t == pdf_dest_xyz || t == pdf_dest_fith || t == pdf_dest_fitbh
                ? static_pdf->page_size.v - pdf_ann_top(p)
                : 0;
    send_tokens(6, pdf_dest_id(p), x, y, 0, 0);
  }
}

// The index can come from a document-created rule. Validate it before
// touching the image dictionary, even when the box has never shipped.
static void image_value(int index) {
  image_dict *im = NULL;
  if (idict_array && index > 0 && index <= static_pdf->ximage_count)
    im = idict_array[index];
  if (!im || (!img_filename(im) && !img_filepath(im))) {
    host_risks |= risk_image;
    return;
  }
  // File content equality is a host dependency, including linked PDFs.
  record_string(img_filename(im));
  record_string(img_filepath(im));
  record_string(img_attr(im));
  mix64(img_pagenum(im));
  mix64(img_pagebox(im));
  mix64(img_colorspace(im));
}

static void nodes(int p);

/* Values are what Lua gets when it asks for them. */
static void user_value(int p) {
  static int depth;
  int t = user_node_type(p), v = user_node_value(p);
  mix64(-1); /* after the attributes */
  mix64(user_node_id(p));
  mix64(t);
  if (t == 'l' || depth == max_user_depth) {
    broken_nodes();
    return;
  }
  depth++;
  switch (t) {
  case 'n':
    nodes(v);
    break;
  case 'a':
    mix64(!!v);
    attributes(v);
    mix64(-1);
    break;
  case 's':
    string_value(v);
    break;
  case 't':
    /* The table for Lua starts with the count of references. */
    mix64(v ? token_info(v) : -1);
    toks_value(v);
    break;
  default:
    mix64(v);
  }
  depth--;
}

static void nodes(int p) {
  static int depth;
  if (p && depth == max_node_depth)
    broken_nodes();
  depth++;
  for (; p; p = vlink(p)) {
    if (nodes_left <= 0 || !is_node(p)) {
      broken_nodes();
      break;
    }
    nodes_left--;
    mix64(type(p));
    mix64(subtype(p));
    int kind = type(p);
    if (nodetype_has_attributes(kind))
      attributes(node_attr(p));
    switch (type(p)) {
    case glyph_node:
      mix64(font(p));
      mix64(character(p));
      mix64(x_displace(p));
      mix64(y_displace(p));
      mix64(ex_glyph(p));
      mix64(lang_data(p));
      mix64(glyph_node_data(p));
      nodes(lig_ptr(p));
      break;
    case vlist_node:
    case hlist_node: {
      union {
        double d;
        uint64_t u;
      } g = {.d = glue_set(p)};
      mix64(g.u);
      mix64(glue_order(p));
      mix64(glue_sign(p));
      mix64(shift_amount(p));
      mix64(box_dir(p));
      nodes(list_ptr(p));
    }
      mix64(width(p));
      mix64(height(p));
      mix64(depth(p));
      break;
    case rule_node:
      mix64(rule_dir(p));
      mix64(rule_left(p));
      mix64(rule_right(p));
      mix64(rule_transform(p));
      if (subtype(p) == image_rule) {
        mix64(rule_index(p));
        image_value(rule_index(p));
      } else if (subtype(p) == box_rule) {
        int k = rule_index(p);
        if (static_pdf && k > 0 && k <= static_pdf->obj_ptr &&
            obj_type(static_pdf, k) == obj_type_xform) {
          mix64(obj_info(static_pdf, k));
          mix64(get_obj_content(k));
        } else {
          mix64(k);
        }
      } else {
        mix64(rule_index(p));
      }
      mix64(width(p));
      mix64(height(p));
      mix64(depth(p));
      break;
    case glue_node:
      glue_value(p);
      nodes(leader_ptr(p));
      break;
    case kern_node:
      mix64(width(p));
      mix64(ex_kern(p));
      break;
    case penalty_node:
      mix64(penalty(p));
      break;
    case ins_node:
      mix64(height(p));
      mix64(depth(p));
      mix64(float_cost(p));
      glue_value(split_top_ptr(p));
      nodes(ins_ptr(p));
      break;
    case mark_node:
      mix64(mark_class(p));
      toks_value(mark_ptr(p));
      break;
    case disc_node:
      mix64(disc_penalty(p));
      nodes(vlink_pre_break(p));
      nodes(vlink_post_break(p));
      nodes(vlink_no_break(p));
      break;
    case adjust_node:
      nodes(adjust_ptr(p));
      break;
    case dir_node:
      mix64(dir_dir(p));
      mix64(dir_level(p));
      break;
    case local_par_node:
      mix64(local_par_dir(p));
      mix64(local_pen_inter(p));
      mix64(local_pen_broken(p));
      mix64(local_box_left_width(p));
      mix64(local_box_right_width(p));
      nodes(local_box_left(p));
      nodes(local_box_right(p));
      break;
    case math_node:
      mix64(surround(p));
      glue_value(p);
      break;
    case boundary_node:
      mix64(boundary_value(p));
      break;
    case margin_kern_node:
      mix64(width(p));
      nodes(margin_char(p));
      break;
    case unset_node:
      mix64(width(p));
      mix64(height(p));
      mix64(depth(p));
      mix64(glue_stretch(p));
      mix64(glue_shrink(p));
      mix64(glue_order(p));
      mix64(glue_sign(p));
      mix64(box_dir(p));
      nodes(list_ptr(p));
      break;
    case whatsit_node:
      switch (subtype(p)) {
      case open_node:
        string_value(open_area(p));
        string_value(open_name(p));
        string_value(open_ext(p));
        mix64(write_stream(p));
        break;
      case close_node:
        mix64(write_stream(p));
        break;
      case write_node:
        mix64(write_stream(p));
        toks_value(write_tokens(p));
        break;
      case special_node:
      case late_special_node:
        toks_value(special_tokens(p));
        break;
      case pdf_annot_node:
        mix64(width(p));
        mix64(height(p));
        mix64(depth(p));
        mix64(pdf_ann_margin(p));
        mix64(static_pdf && pdf_annot_objnum(p) > 0 &&
              pdf_annot_objnum(p) <= static_pdf->obj_ptr &&
              is_obj_scheduled(static_pdf, pdf_annot_objnum(p)));
        toks_value(pdf_annot_data(p));
        break;
      case pdf_setmatrix_node:
        toks_value(pdf_setmatrix_data(p));
        break;
      case pdf_link_state_node:
        mix64(pdf_link_state(p));
        break;
      case pdf_refobj_node: {
        int k = pdf_obj_objnum(p);
        mix64(get_obj_content(k));
        mix64(static_pdf && k > 0 && k <= static_pdf->obj_ptr &&
              is_obj_scheduled(static_pdf, k));
        break;
      }
      case pdf_end_link_node:
      case save_pos_node:
      case pdf_save_node:
      case pdf_restore_node:
        break;
      case late_lua_node:
        host_risks |= risk_pending_lua;
        break;
      case user_defined_node:
        user_value(p);
        break;
      case pdf_thread_node:
      case pdf_start_thread_node:
      case pdf_end_thread_node:
      case pdf_thread_data_node:
        host_risks |= risk_thread;
        break;
      case pdf_late_literal_node:
      case pdf_literal_node:
        mix64(pdf_literal_mode(p));
        if (pdf_literal_type(p) != lua_refid_literal)
          toks_value(pdf_literal_data(p));
        else
          host_risks |= risk_pending_lua;
        break;
      case pdf_colorstack_node:
        mix64(pdf_colorstack_cmd(p));
        mix64(pdf_colorstack_stack(p));
        if (pdf_colorstack_cmd(p) <= colorstack_data)
          toks_value(pdf_colorstack_data(p));
        break;
      case pdf_dest_node:
        destination_value(p);
        break;
      case pdf_start_link_node:
        mix64(pdf_ann_margin(p));
        toks_value(pdf_link_attr(p));
        action_value(pdf_link_action(p));
        mix64(width(p));
        mix64(height(p));
        mix64(depth(p));
        break;
      default:
        host_risks |= risk_whatsit;
      }
      break;
    default:
      host_risks |=
          kind >= style_node && kind <= delim_node ? risk_math : risk_node;
    }
  }
  mix64(-2);
  depth--;
}
static void logical(int p, memory_word w, int level) {
  if (p >= int_base && p <= eqtb_size) {
    mix64(level);
    mix64(w.cint);
    return;
  }
  int t = eq_type_field(w), v = equiv_field(w);
  mix64(eq_level_field(w));
  mix64(t);
  switch (t) {
  case call_cmd:
  case long_call_cmd:
  case outer_call_cmd:
  case long_outer_call_cmd:
    toks_value(v);
    break;
  case box_ref_cmd:
    nodes(v);
    break;
  case glue_ref_cmd:
    glue_value(v);
    break;
  case shape_ref_cmd:
    if (v) {
      mix64(vinfo(v + 1));
      for (int i = 2; i < subtype(v); i++)
        mix64(varmem[v + i].cint);
    }
    break;
  default:
    mix64(v);
  }
}
// PDF objects created by TeX store their bytes in the Lua registry until
// shipout. Digest their content by value before the backend releases them.
static void object_bytes(int ref) {
  if (ref == LUA_NOREF) {
    mix64(-1);
    return;
  }
  size_t size;
  lua_rawgeti(Luas, LUA_REGISTRYINDEX, ref);
  const char *data = lua_tolstring(Luas, -1, &size);
  if (!data)
    host_risks |= risk_object;
  else {
    mix64(size);
    for (size_t i = 0; i < size; ++i)
      mix64((unsigned char)data[i]);
  }
  lua_pop(Luas, 1);
}

void record_object(int k) {
  if (!record_flags)
    return;
  PDF pdf = static_pdf;
  digest = 1469598103934665603ULL;
  mix64(obj_type_obj);
  mix64(!!obj_data_ptr(pdf, k));
  if (obj_data_ptr(pdf, k)) {
    if (obj_obj_is_file(pdf, k))
      host_risks |= risk_object;
    mix64(obj_obj_flags(pdf, k));
    mix64(obj_obj_pdfcompresslevel(pdf, k));
    mix64(obj_obj_objstm_threshold(pdf, k));
    object_bytes(obj_obj_stream_attr(pdf, k));
    object_bytes(obj_obj_data(pdf, k));
  }
  store_obj_content(k, digest);
}

void record_annotation(int p) {
  if (!record_flags)
    return;
  digest = annot_layout_digest;
  mix64(pdf_annot_objnum(p));
  toks_value(pdf_annot_data(p));
  annot_layout_digest = digest;
}

static uint64_t form_outside(void);
void record_form(int k, int p) {
  if (!record_flags)
    return;
  PDF pdf = static_pdf;
  digest = 1469598103934665603ULL;
  mix64(obj_type_xform);
  mix64(obj_xform_type(pdf, k));
  mix64(obj_xform_margin(pdf, k));
  toks_value(obj_xform_attr(pdf, k));
  toks_value(obj_xform_resources(pdf, k));
  // A list has what all forms get too, which no later page needs to read.
  mix64(form_outside());
  begin_nodes();
  nodes(p);
  store_obj_content(k, digest);
}

// An alignment preamble interleaves tab skips and column templates. The
// templates reuse ordinary node fields for token lists and span pointers.
static void alignment(int first_col, int current, int span, int loop,
                      int adjustments, int pre_adjustments) {
  for (int p = first_col; p; p = vlink(p)) {
    mix64(p == current);
    mix64(p == span);
    mix64(p == loop);
    if (type(p) == glue_node) {
      glue_value(p);
    } else if (type(p) == align_record_node) {
      mix64(width(p));
      mix64(vinfo(p + list_offset));
      tokens(vlink(p + depth_offset));
      tokens(vinfo(p + depth_offset));
      for (int q = vinfo(p + 1); q && q != end_span; q = vinfo(q + 1)) {
        mix64(span_span(q));
        mix64(width(q));
      }
      mix64(-1);
    } else {
      host_risks |= risk_alignment;
      break;
    }
  }
  nodes(adjustments ? vlink(adjustments) : 0);
  nodes(pre_adjustments ? vlink(pre_adjustments) : 0);
}

static void page_builder(void) {
  extern pointer align_ptr, cur_align, cur_span, cur_loop, cur_head,
      cur_pre_head;
  extern void record_colors(void), record_randoms(void), record_languages(void);
  mix64(align_state);
  if (align_ptr) {
    alignment(vlink(align_head), cur_align, cur_span, cur_loop, cur_head,
              cur_pre_head);
    for (int a = align_ptr; vinfo(a + 1); a = vinfo(a + 1)) {
      mix64(vlink(a + 3));
      int columns = vinfo(a + 2);
      int current = vlink(a + 1);
      int span = vlink(a + 2);
      int loop = vinfo(a + 3);
      int post = vinfo(a + 4);
      alignment(columns, current, span, loop, post, vinfo(a + 5));
    }
  }
  mix64(output_active);
  mix64(dead_cycles);
  mix64(page_max_depth);
  mix64(least_page_cost);
  if (least_page_cost < awful_bad) {
    mix64(best_size);
    for (int p = vlink(page_head); p; p = vlink(p)) {
      if (nodes_left-- <= 0 || !is_node(p)) {
        broken_nodes();
        break;
      }
      mix64(p == best_page_break);
    }
  }
  mix64(last_penalty);
  mix64(last_kern);
  mix64(last_node_type);
  if (last_glue != max_halfword)
    glue_value(last_glue);
  record_languages();
  record_randoms();
  record_colors();
  // Keep the logical TeX stream number. Descriptor numbers alone can be
  // reused for a different file, so also report the binding to the adapter.
  for (int k = 0; k <= last_file_selector; ++k)
    if (write_open[k]) {
      mix64(k);
      host_event(10, NULL, 0, k, fileno(write_file[k]), -1, 0);
    }
  mix64(-1);
  for (int k = 0; k < 16; ++k)
    if (read_open[k] != closed) {
      mix64(k);
      mix64(read_open[k]);
      if (read_file_callback_id[k + 1] || !read_file[k])
        host_risks |= risk_pending_lua;
      else
        host_event(10, NULL, 0, k, fileno(read_file[k]), ftell(read_file[k]),
                   1);
    }
  mix64(-1);
}

static void dest_tree(PDF pdf, int t) {
  struct avl_table *tree = pdf->obj_tree[t];
  mix64(t);
  if (!tree)
    return;
  struct avl_traverser tr;
  for (oentry *oe = (oentry *)avl_t_first(&tr, tree); oe;
       oe = (oentry *)avl_t_next(&tr)) {
    mix64(oe->u_type);
    if (oe->u_type == union_type_int)
      mix64(oe->u.int0);
    else
      record_string(oe->u.str0);
    mix64(!!obj_dest_ptr(pdf, oe->objptr));
  }
  mix64(-1);
}

/* The backend stores these strings in the registry, independently of the
   TeX token registers. Use raw lookups and interned keys, as pdfgen.c does.
   No metamethods, conversions or NUL-terminated string comparisons. */
static void registry_string(int key) {
  lua_rawgeti(Luas, LUA_REGISTRYINDEX, lua_key_index(pdf_data));
  lua_rawget(Luas, LUA_REGISTRYINDEX);
  if (!lua_istable(Luas, -1)) {
    host_risks |= risk_object;
    lua_pop(Luas, 1);
    return;
  }
  lua_rawgeti(Luas, LUA_REGISTRYINDEX, key);
  lua_rawget(Luas, -2);
  if (lua_type(Luas, -1) == LUA_TSTRING) {
    size_t len;
    const char *data = lua_tolstring(Luas, -1, &len);
    mix64(len);
    for (size_t i = 0; i < len; i++)
      mix64((unsigned char)data[i]);
  } else {
    mix64(-1);
  }
  lua_pop(Luas, 2);
}

/* What LuaTeX adds to a form from outside when it writes it. That is with the
   first page that uses the form, which can be long after it was saved. */
static uint64_t form_outside(void) {
  extern int images_change(void);
  uint64_t before = digest;
  unsigned char *flags = record_flags;
  /* The boundary has these registers. Looking is no read by the document. */
  record_flags = NULL;
  digest = 1469598103934665603ULL;
  toks_value(pdf_xform_attr);
  toks_value(pdf_xform_resources);
  registry_string(lua_key_index(xformattributes));
  registry_string(lua_key_index(xformresources));
  mix64(images_change());
  uint64_t result = digest | 1;
  record_flags = flags;
  digest = before;
  return result;
}

/* The same when each form was saved, or 0 if it was written another way. */
static uint64_t *form_saved;
static int form_saved_cap;

void form_save(int k) {
  if (k >= form_saved_cap) {
    int cap = 2 * (k + 1);
    form_saved = xrealloc(form_saved, cap * sizeof(uint64_t));
    memset(form_saved + form_saved_cap, 0,
           (cap - form_saved_cap) * sizeof(uint64_t));
    form_saved_cap = cap;
  }
  form_saved[k] = form_outside();
}

/* Whether it was written, or would be now, as it was when it was saved. Colours
   that one form leaves open reach all later ones. */
int form_is_as_saved(int k) {
  extern int form_colors_are_new(void);
  if (k <= 0 || k >= form_saved_cap || !form_saved[k])
    return 0;
  return is_obj_written(static_pdf, k) ||
         (form_saved[k] == form_outside() && form_colors_are_new());
}

/* Before the first byte of a form. Later pages with it depend on this too. */
void form_write(int k) {
  int is_same = form_is_as_saved(k);
  if (!is_same && k < form_saved_cap)
    form_saved[k] = 0;
  if (!record_flags)
    return;
  digest = get_obj_content(k);
  mix64(is_same);
  store_obj_content(k, digest);
}

/* Both TeX and Lua update backend registers. Some settings are latched
   when the file opens, others are consulted only at PDF close. Inherited
   page attributes in particular can change even previously shipped pages. */
static void pdf_page_settings(PDF pdf) {
  for (int i = c_pdf_compress_level; i <= c_pdf_ptex_prefix; i++) {
    switch (i) {
    case c_pdf_compress_level:
    case c_pdf_obj_compress_level:
    case c_pdf_recompress:
    case c_pdf_omit_infodict:
    case c_pdf_suppress_optional_info:
    case c_pdf_ptex_prefix:
      break;
    default:
      mix64(get_tex_extension_count_register(i));
    }
  }
  for (int i = d_pdf_h_origin; i <= d_pdf_xform_margin; i++)
    mix64(get_tex_extension_dimen_register(i));
  for (int i = t_pdf_page_attr; i <= t_pdf_pk_mode; i++)
    toks_value(get_tex_extension_toks_register(i));
  registry_string(lua_key_index(pageattributes));
  registry_string(lua_key_index(pagesattributes));
  registry_string(lua_key_index(pageresources));
  registry_string(lua_key_index(xformattributes));
  registry_string(lua_key_index(xformresources));
  mix64(pdf->major_version);
  mix64(pdf->minor_version);
  mix64(pdf->gamma);
  mix64(pdf->image_gamma);
  mix64(pdf->image_hicolor);
  mix64(pdf->image_apply_gamma);
  mix64(pdf->pk_resolution);
  mix64(pdf->pk_fixed_dpi);
  mix64(pdf->decimal_digits);
  mix64(pdf->gen_tounicode);
  mix64(pdf->omit_cidset);
  mix64(pdf->omit_charset);
  mix64(pdf->omit_mediabox);
  mix64(pdf->inclusion_copy_font);
  mix64(t1_wide_mode);
  mix64(pdf_mapping_history);
}

static void boundary(void) {
  page_builder();
  /* TeX gives up after 100 errors without the end of a paragraph, and an
     error or a missing file ends the run in some modes only. */
  mix64(error_count);
  mix64(interaction);
  mix64(cur_level);
  mix64(cur_group);
  for (int i = 0; i < save_ptr; i++) {
    int k = save_type(i);
    mix64(k);
    if (k == saved_eqtb) {
      int p = save_value(i + 1);
      logical(p, save_word(i), save_level(i + 1));
    } else if (k == restore_old_value || k == restore_zero) {
      int p = save_value(i);
      identity(p);
      /* A global assignment can leave the same saves on the stack but
         cancel their restoration. Compare that decision here so popping
         an older save need not read the value it replaces (often a box
         that was just shipped). */
      int level = p >= int_base && p <= eqtb_size ? xeq_level[p]
                                                  : eq_level_field(eqtb[p]);
      if (level == level_one)
        mix64(-1);
    } else if (k == insert_token && save_value(i) >= cs_token_flag) {
      mix64(cs_token_flag);
      identity(save_value(i) - cs_token_flag);
    } else if (k == saved_math) {
      host_risks |= risk_math;
    } else if (k == saved_attrlist || k == saved_boxattr) {
      attributes(save_value(i));
      mix64(-1);
    } else if (k != saved_line) {
      if (k == level_boundary)
        mix64(save_level(i));
      if (k > saved_eqtb)
        host_risks |= risk_save;
      mix64(save_value(i));
    }
  }
  mix64(cur_if);
  mix64(if_limit);
  for (int p = cond_ptr; p; p = vlink(p)) {
    mix64(if_limit_type(p));
    mix64(if_limit_subtype(p));
  }
  for (int i = 0; i <= biggest_used_mark; i++) {
    toks_value(top_mark(i));
    toks_value(first_mark(i));
    toks_value(bot_mark(i));
    toks_value(split_first_mark(i));
    toks_value(split_bot_mark(i));
  }
  for (int i = 0; i <= nest_ptr; i++) {
    mix64(nest[i].mode_field);
    mix64(nest[i].pg_field);
    mix64(nest[i].prev_depth_field);
    mix64(nest[i].space_factor_field);
    mix64(nest[i].eTeX_aux_field);
    mix64(nest[i].math_field);
    mix64(nest[i].math_style_field);
    if (nest[i].incompleat_noad_field)
      host_risks |= risk_math;
    nodes(nest[i].dirs_field);
    nodes(vlink(nest[i].head_field));
  }
  nodes(vlink(page_head));
  nodes(vlink(hold_head));
  for (int p = vlink(page_ins_head); p && p != page_ins_head; p = vlink(p)) {
    if (nodes_left-- <= 0 || !is_node(p)) {
      broken_nodes();
      break;
    }
    mix64(type(p));
    mix64(subtype(p));
    mix64(height(p));
    /* `nodes` has checked these, but each insert goes through all of them. */
    for (int q = vlink(page_head); q; q = vlink(q)) {
      if (nodes_left-- <= 0) {
        broken_nodes();
        break;
      }
      mix64(q == last_ins_ptr(p));
      mix64(q == best_ins_ptr(p));
      if (type(p) == split_up_node && q == broken_ins(p)) {
        mix64(-1);
        for (int r = ins_ptr(q); r; r = vlink(r))
          mix64(r == broken_ptr(p));
      }
    }
  }
  mix64(insert_penalties);
  mix64(page_contents);
  for (int i = 0; i < 8; i++)
    mix64(page_so_far[i]);
  for (int i = 0; i < param_ptr; i++)
    tokens(param_stack[i]);
  for (int i = 0; i <= input_ptr; i++) {
    in_state_record a = i == input_ptr ? cur_input : input_stack[i];
    mix64(a.state_field);
    mix64(a.index_field);
    if (a.state_field == token_list)
      tokens(a.loc_field);
    else {
      string_value(a.name_field);
      mix64(a.cattable_field);
      for (int j = a.loc_field; j <= a.limit_field; j++)
        mix64(buffer[j]);
      mix64(-3);
    }
  }
  /* Live PDF state that can affect later pages or the last page on PDF close,
     without raw object numbers or past shipped actions/outlines. */
  PDF pdf = static_pdf;
  pdf_page_settings(pdf);
  mix64(pdf->link_state);
  mix64(pdf->link_stack_ptr);
  for (int i = 1; i <= pdf->link_stack_ptr; i++) {
    mix64(pdf->link_stack[i].nesting_level);
    mix64(pdf->link_stack[i].direction);
    mix64(pdf->link_stack[i].count);
    nodes(pdf->link_stack[i].link_node);
  }
  mix64(pdf->xform_count);
  mix64(pdf->ximage_count);
  if (pdf->last_thread)
    host_risks |= risk_thread;
  for (int k = pdf->head_tab[obj_type_ximage]; k; k = obj_link(pdf, k)) {
    int idx = obj_data_ptr(pdf, k);
    mix64(idx);
    image_value(idx);
  }
  mix64(-4);
  dest_tree(pdf, obj_type_dest);
  dest_tree(pdf, obj_type_struct_dest);
}

static uint64_t pdf_final_digest(void) {
  digest = pdf_final_history;
  toks_value(pdf_info_toks);
  toks_value(pdf_catalog_toks);
  toks_value(pdf_names_toks);
  toks_value(pdf_trailer_toks);
  mix64(!!pdf_catalog_openaction);
  toks_value(pdf_trailer_id);
  registry_string(lua_key_index(catalog));
  registry_string(lua_key_index(info));
  registry_string(lua_key_index(names));
  registry_string(lua_key_index(trailer));
  registry_string(lua_key_index(trailerid));
  mix64(pdf_compress_level);
  mix64(pdf_obj_compress_level);
  mix64(pdf_recompress);
  mix64(pdf_omit_infodict);
  mix64(pdf_suppress_optional_info);
  mix64(pdf_ptex_prefix);
  mix64(static_pdf->force_file);
  mix64(static_pdf->omit_infodict);
  mix64(static_pdf->compress_level);
  mix64(static_pdf->objcompresslevel);
  mix64(static_pdf->recompress);
  return digest;
}

static uint64_t pdf_obj_layout_digest(void) {
  PDF pdf = static_pdf;
  digest = 1469598103934665603ULL;
  mix64(pdf->obj_ptr);
  mix64(annot_layout_digest);
  for (int k = 1; k <= pdf->obj_ptr; k++) {
    int t = obj_type(pdf, k);
    /* pdf.getnofobjects() distinguishes written and dropped objects. */
    mix64(((uint64_t)t << 1) | is_obj_written(pdf, k));
    if (t == obj_type_page)
      mix64(obj_info(pdf, k));
    if (t == obj_type_obj || t == obj_type_xform || t == obj_type_ximage)
      mix64(is_obj_scheduled(pdf, k));
  }
  for (int k = pdf->head_tab[obj_type_obj]; k; k = obj_link(pdf, k)) {
    mix64(k);
    mix64(get_obj_content(k));
  }
  mix64(-1);
  for (int k = pdf->head_tab[obj_type_xform]; k; k = obj_link(pdf, k)) {
    mix64(k);
    mix64(get_obj_content(k));
  }
  mix64(-2);
  for (int k = pdf->head_tab[obj_type_ximage]; k; k = obj_link(pdf, k)) {
    mix64(k);
    mix64(obj_data_ptr(pdf, k));
  }
  mix64(-3);
  for (int k = pdf->head_tab[obj_type_font]; k; k = obj_link(pdf, k)) {
    mix64(k);
    mix64(obj_info(pdf, k));
  }
  return digest;
}

static void emit(unsigned p, int f, uint64_t v) {
  static int capacity;
  if (count == capacity) {
    capacity = capacity ? capacity * 2 : 4096;
    entries = xrealloc(entries, capacity * sizeof(record_entry));
  }
  record_entry *row = &entries[count++];
  *row = (record_entry){p, f, v, NULL, 0};
  if (p && p <= eqtb_top && is_name(p) && cs_text(p) >= STRING_OFFSET) {
    int s = cs_text(p);
    row->name = (const char *)str_string(s);
    row->length = str_length(s);
  }
}

// The outer table ID is stable across restores and independent runs. Bit 3
// keeps a table live even if no code on the next page explicitly reads it.
// Fold the entire logical table, including saved entries still to be restored.
// Hashing allocated default leaves would distinguish a reverted local change.
static void table_item(unsigned id, int code, sa_tree_item value) {
  mix64(code);
  int param = code % 256;
  if (id == 7 && param >= math_param_first_mu_glue &&
      param <= math_param_inner_inner_spacing &&
      value.int_value > thick_mu_skip_code && valid_node(value.int_value))
    glue_value(value.int_value);
  else
    mix64(value.uint_value);
  if (id == 5)
    mix64(value.dump_uint.value_2);
}

static void sparse_values(unsigned id, sa_tree t) {
  mix64(t->dflt.uint_value);
  if (t->tree) {
    for (int h = 0; h < HIGHPART; ++h) {
      if (!t->tree[h])
        continue;
      for (int m = 0; m < MIDPART; ++m) {
        sa_tree_item *leaf = t->tree[h][m];
        if (!leaf)
          continue;
        for (int l = 0; l < LOWPART; ++l)
          if (leaf[l].uint_value != t->dflt.uint_value ||
              (id == 5 && leaf[l].dump_uint.value_2))
            table_item(id, (h * MIDPART + m) * LOWPART + l, leaf[l]);
      }
    }
  }
  mix64(-1);
  for (int j = 1; j <= t->stack_ptr; ++j) {
    sa_stack_item item = t->stack[j];
    if (item.level > 0) {
      mix64(item.level);
      table_item(id, item.code, item.value);
    }
  }
}

void record_table(unsigned id, sa_tree t, int valid) {
  if (!t || !t->record_dirty)
    return;
  t->record_dirty = 0;
  digest = 1469598103934665603ULL;
  mix64(valid);
  sparse_values(id, t);
  emit(0x80000000u | id, 15, digest);
}

static void glyph_value(charinfo *ci) {
  mix64(!!ci);
  if (!ci)
    return;
  mix64(get_charinfo_index(ci));
  mix64(get_charinfo_width(ci));
  mix64(get_charinfo_height(ci));
  mix64(get_charinfo_depth(ci));
  mix64(get_charinfo_italic(ci));
  mix64(get_charinfo_lp(ci));
  mix64(get_charinfo_rp(ci));
  mix64(get_charinfo_ef(ci));
  mix64(get_charinfo_tag(ci));
  mix64(ci->remainder);
  for (const liginfo *l = get_charinfo_ligatures(ci); l && !lig_end(*l); ++l) {
    mix64(l->adj);
    mix64(l->lig);
    mix64(l->type);
  }
  mix64(end_ligature);
  for (const kerninfo *k = get_charinfo_kerns(ci); k && !kern_end(*k); ++k) {
    mix64(k->adj);
    mix64(k->sc);
  }
  mix64(end_kern);
}

static void record_fonts(void) {
  static int seen = -1;
  int last = max_font_id();
  for (int f = 0; f <= last; ++f) {
    texfont *t = font_tables[f];
    if (!t || (f <= seen && !t->_record_dirty))
      continue;
    t->_record_dirty = 0;
    digest = 1469598103934665603ULL;
    record_string(font_name(f));
    record_string(font_filename(f));
    string_value(pdf_font_attr(f));
    mix64(font_size(f));
    mix64(font_checksum(f));
    mix64(font_slant(f));
    mix64(font_extend(f));
    mix64(font_max_shrink(f));
    mix64(font_max_stretch(f));
    mix64(font_step(f));
    mix64(hyphen_char(f));
    mix64(skew_char(f));
    mix64(t->_ligatures_disabled);
    mix64(font_params(f));
    for (int j = 1; j <= font_params(f); ++j)
      mix64(font_param(f, j));
    // The sparse map binds character codes to entries in the dense array.
    sparse_values(0, t->_characters);
    glyph_value(t->_left_boundary);
    glyph_value(t->_right_boundary);
    mix64(t->_charinfo_count);
    for (int j = 1; j <= t->_charinfo_count; ++j)
      glyph_value(&t->_charinfo[j]);
    emit(0xc0000000u | f, 15, digest);
  }
  seen = last;
}

static void emit_line_rows(void) {
  /* Bit zero carries provenance through a saved definition, including
     nested groups spanning several shipouts. The boundary compares the
     saved values themselves. Only propagate this page's dependencies if
     the old suffix actually uses a restored value. */
  unsigned saved = 0;
  for (int i = 0; i < save_ptr; ++i) {
    if (save_line_taint[i]) {
      saved |= save_line_taint[i] & ~LINE_LITERAL;
      save_line_taint[i] = 1;
    }
  }
  int limit = in_open;
  if (prev_in_open > limit)
    limit = prev_in_open;
  if (max_line_touched > limit)
    limit = max_line_touched;
  if (limit > max_in_open)
    limit = max_in_open;
  for (int k = 0; k <= limit; ++k) {
    digest = 1469598103934665603ULL;
    if (k <= in_open) {
      mix64(1);
      mix64(k == in_open ? line : line_stack[k + 1]);
    } else {
      mix64(0);
    }
    unsigned f = line_flags[k];
    if (k == 0)
      f |= 2u | (saved << 16);
    line_flags[k] = 0;
    if (!line_seen[k] || prev_line_digest[k] != digest) {
      prev_line_digest[k] = digest;
      line_seen[k] = 1;
      f |= 4;
    }
    if (f)
      emit(0x80030000u + (unsigned)k, f, digest);
  }
  prev_in_open = in_open;
  max_line_touched = -1;

  digest = 1469598103934665603ULL;
  for (int i = 0; i <= nest_ptr; ++i)
    mix64(nest[i].ml_field);
  mix64(-1);
  for (int i = 0; i < save_ptr; ++i)
    if (save_type(i) == saved_line)
      mix64(save_value(i));
  mix64(-2);
  mix64(if_line);
  for (int p = cond_ptr; p; p = vlink(p))
    mix64(if_line_field(p));
  mix64(-3);
  mix64(synctex_get_mode());
  mix64(synctex_get_tag());
  mix64(synctex_get_line());
  int sf = saved_line_read ? 1 : 0;
  saved_line_read = 0;
  if (!saved_line_seen || prev_saved_line_digest != digest) {
    prev_saved_line_digest = digest;
    saved_line_seen = 1;
    sf |= 4;
  }
  if (sf)
    emit(0x8003ffffu, sf, digest);
}

static void emit_pdf_counter_rows(void) {
  int vals[7] = {
      pdf_last_obj,         pdf_last_annot,         pdf_last_link,
      last_saved_box_index, last_saved_image_index, last_saved_image_pages,
      pdf_retval,
  };
  for (int c = 0; c < 7; ++c) {
    digest = 1469598103934665603ULL;
    mix64(vals[c]);
    int f = pdf_counter_flags[c];
    pdf_counter_flags[c] = 0;
    if (!pdf_counter_seen[c] || prev_pdf_counter[c] != digest) {
      prev_pdf_counter[c] = digest;
      pdf_counter_seen[c] = 1;
      f |= 4;
    }
    if (f)
      emit(0x80040001u + (unsigned)c, f, digest);
  }
  PDF pdf = static_pdf;
  for (int k = pdf->head_tab[obj_type_ximage]; k; k = obj_link(pdf, k)) {
    if (k > page_start_obj_ptr)
      emit(0x90000000u + k, 6, obj_data_ptr(pdf, k));
    else if (k < image_cap && image_reads[k]) {
      emit(0x90000000u + k, 1, obj_data_ptr(pdf, k));
      image_reads[k] = 0;
    }
  }
  uint64_t layout = pdf_obj_layout_digest();
  int lf = pdf_obj_layout_read ? 1 : 0;
  pdf_obj_layout_read = 0;
  if (!pdf_layout_seen || prev_pdf_layout != layout) {
    prev_pdf_layout = layout;
    pdf_layout_seen = 1;
    lf |= 4;
  }
  if (lf)
    emit(0x80040008u, lf, layout);
  page_start_obj_ptr = static_pdf ? static_pdf->obj_ptr : 0;
}

void record_start(void) {
  if (!host_recording())
    return;
  ids = xmalloc((eqtb_top + 1) * sizeof(int));
  previous = xcalloc(eqtb_top + 1, sizeof(uint64_t));
  record_flags = xcalloc(eqtb_top + 1, 1);
  line_taint = xcalloc(eqtb_top + 1, sizeof(uint16_t));
  obj_taint = xcalloc(eqtb_top + 1, sizeof(uint8_t));
  taint_ids = xmalloc((eqtb_top + 1) * sizeof(int));
  save_line_taint = xcalloc(save_size, sizeof(uint16_t));
  save_obj_taint = xcalloc(save_size, sizeof(uint8_t));
  save_origin = xcalloc(save_size, sizeof(uint8_t));
  line_flags = xcalloc(max_in_open + 1, 1);
  line_seen = xcalloc(max_in_open + 1, 1);
  prev_line_digest = xcalloc(max_in_open + 1, sizeof(uint64_t));
  record_active = 1;
}

void record_page(void) {
  record_errors();
  if (host_pages > 1)
    host_risks |= 16;
  host_pages = 0;
  if (!record_active) {
    host_event(7, NULL, 0, host_risks, host_errors, 0, 0);
    return;
  }
  record_active = 0;
  unsigned char *flags = record_flags;
  record_flags = NULL;
  if (pending_obj_macro) {
    pdf_obj_layout_read = 1;
    pending_obj_macro = 0;
  }
  count = 0;
  begin_nodes();
  /* A live save can escape to a later page. Keep it as an incoming
     read even if the current binding has already been replaced. */
  for (int i = 0; i < save_ptr; i++) {
    if (save_origin[i] == earlier_page)
      continue;
    if (save_origin[i] == incoming) {
      int p = save_value(save_type(i) == saved_eqtb ? i + 1 : i);
      flags[p] |= 1;
    }
    save_origin[i] = earlier_page;
  }
  for (int i = 0; i < used; i++) {
    int p = ids[i], f = flags[p] & 3;
    uint16_t lt = line_taint[p];
    line_taint[p] = 0;
    flags[p] = obj_taint[p] ? 128 : 0;
    unsigned dep = (lt & ~LINE_LITERAL) << 16;
    if (previous[p] && !(f & 2) && is_name(p)) {
      emit(p, f | dep, previous[p]);
      continue;
    }
    digest = 1469598103934665603ULL;
    logical(p, eqtb[p], p <= eqtb_size ? xeq_level[p] : 0);
    if (previous[p] != digest) {
      previous[p] = digest;
      f |= 4;
    }
    emit(p, f | dep, digest);
  }
  used = 0;
  for (int i = 0; i < taint_used; ++i) {
    int p = taint_ids[i];
    if (line_taint[p]) {
      record_line_mask_page(line_taint[p]);
      line_taint[p] = 0;
      flags[p] = obj_taint[p] ? 128 : 0;
    } else {
      flags[p] &= ~16;
    }
  }
  taint_used = 0;
  extern void record_text_tables(void), record_math_codes(void),
      record_math_tables(void);
  record_text_tables();
  record_math_codes();
  record_math_tables();
  record_fonts();
  emit_line_rows();
  emit_pdf_counter_rows();
  digest = 1469598103934665603ULL;
  boundary();
  uint64_t live = digest, final_pdf = pdf_final_digest();
  /* Lua can read metadata back, even when the PDF writer only needs it
     at close. An old suffix with no such consumer ignores this row. */
  emit(0x80040009u, 4 | pdf_final_read, final_pdf);
  pdf_final_read = 0;
  emit(0, 0, live);
  emit(0, 1, links);
  emit(0, 2, final_pdf);
  links = 0;
  record_flags = flags;
  record_active = 1;
  host_event(7, entries, count, host_risks, host_errors, 0, 0);
}

// Reads between the last shipout and TeX's final cleanup are dependencies
// of closing writes. No checkpoint, page or resumable boundary is produced.
void record_finish(void) {
  record_errors();
  if (!record_active)
    return;
  record_active = 0;
  count = 0;
  for (int i = 0; i < used; i++)
    if (record_flags[ids[i]] & 1)
      emit(ids[i], 1, 0);
  for (int k = 0; k <= max_line_touched; k++)
    if (line_flags[k] & 1)
      emit(0x80030000u + k, 1, 0);
  if (saved_line_read)
    emit(0x8003ffffu, 1, 0);
  for (int k = 0; k < 7; k++)
    if (pdf_counter_flags[k] & 1)
      emit(0x80040001u + k, 1, 0);
  if (pdf_obj_layout_read)
    emit(0x80040008u, 1, 0);
  if (pdf_final_read)
    emit(0x80040009u, 1, 0);
  for (int k = 1; k < image_cap; k++)
    if (image_reads[k])
      emit(0x90000000u + k, 1, 0);
  host_event(12, entries, count, host_risks, host_errors, 0, 0);
  record_flags = NULL;
}
