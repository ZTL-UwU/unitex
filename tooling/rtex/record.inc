// SPDX-License-Identifier: GPL-2.0-or-later
// Included once from equivalents.c. Changed by unitex on 2026-12-28.
// Flags: 1 needs the incoming value, 2 assigned, 4 changed digest.
unsigned char *record_flags;
static int *ids, used;
static uint64_t *previous;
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
extern int host_recording(void);
extern void host_event(int, const void *, int, int, int, int, int);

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
  host_wait = 5;
}
static int record_active;
void record_touch(int p, int f) {
  if (!record_active)
    return;
  if (!record_flags[p])
    ids[used++] = p;
  else
    f &= 2;
  record_flags[p] |= f;
}
#define CATS 16384
static struct {
  int h, n;
  unsigned char f;
} cats[CATS];
void record_cat(int h, int n, int f) {
  if (!record_active)
    return;
  unsigned probes = 0;
  if (h < 0 || h >= 1024 || n < 0 || n >= 0x200000) {
    host_risks |= 4;
    return;
  }
  unsigned i = (n * 31u + h * 137u) % CATS;
  while (cats[i].f && (cats[i].h != h || cats[i].n != n)) {
    if (++probes == CATS) {
      host_risks |= 4;
      return;
    }
    i = (i + 1) % CATS;
  }
  cats[i].h = h;
  cats[i].n = n;
  cats[i].f |= f;
}
static uint64_t digest;
static void mix64(uint64_t v) {
  digest = (digest ^ v) * 1099511628211ULL;
  digest ^= digest >> 31;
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
static uint64_t prefix, links;

static void action_value(int a) {
  mix64(!!a);
  if (!a)
    return;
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
  digest = prefix;
  mix64(links);
  prefix = digest;
}

void record_outline(int title, int target, int children, int attr) {
  digest = prefix;
  toks_value(title);
  mix64(target);
  mix64(children);
  toks_value(attr);
  prefix = digest;
  if (target)
    host_risks |= 8; /* useobjnum can point at arbitrary PDF */
}

static void send_tokens(int kind, int p, int x, int y, int w, int h) {
  int length;
  char *s = tokenlist_to_cstring(p, true, &length);
  host_event(kind, s, length, x, y, w, h);
  xfree(s);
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
  if (pdf_action_type(a) == pdf_action_goto && !pdf_action_file(a) &&
      (pdf_action_named_id(a) & 1))
    send_tokens(4, pdf_action_id(a), x - m, top - m, dx + 2 * m, dy + 2 * m);
  else if (pdf_action_type(a) == pdf_action_user)
    send_tokens(5, pdf_action_tokens(a), x - m, top - m, dx + 2 * m,
                dy + 2 * m);
  else
    host_risks |= 8;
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

static void nodes(int p) {
  for (; p; p = vlink(p)) {
    mix64(type(p));
    mix64(subtype(p));
    int kind = type(p);
    if (nodetype_has_attributes(kind) && node_attr(p)) {
      for (int a = vlink(node_attr(p)); a; a = vlink(a)) {
        mix64(attribute_id(a));
        mix64(attribute_value(a));
      }
    }
    switch (type(p)) {
    case glyph_node:
      mix64(font(p));
      mix64(character(p));
      mix64(x_displace(p));
      mix64(y_displace(p));
      mix64(ex_glyph(p));
      mix64(lang_data(p));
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
      nodes(list_ptr(p));
    }
    // fall through
    case rule_node:
      if (type(p) == rule_node && subtype(p) == image_rule) {
        image_dict *im = idict_array[rule_index(p)];
        const char *s = img_filepath(im);
        if (!s)
          s = img_filename(im);
        if (s)
          while (*s)
            mix64(*s++);
        mix64(img_pagenum(im));
        mix64(rule_transform(p));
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
      nodes(vlink_pre_break(p));
      nodes(vlink_post_break(p));
      nodes(vlink_no_break(p));
      break;
    case whatsit_node:
      switch (subtype(p)) {
      case pdf_literal_node:
        mix64(pdf_literal_mode(p));
        if (pdf_literal_type(p) != lua_refid_literal)
          toks_value(pdf_literal_data(p));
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
        toks_value(pdf_link_attr(p));
        action_value(pdf_link_action(p));
        mix64(width(p));
        mix64(height(p));
        mix64(depth(p));
        break;
      }
      break;
    }
  }
  mix64(-2);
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
static void boundary(void) {
  mix64(cur_level);
  mix64(cur_group);
  for (int i = 0; i < save_ptr; i++) {
    int k = save_type(i);
    mix64(k);
    if (k == saved_eqtb) {
      int p = save_value(i + 1);
      logical(p, save_word(i), save_level(i + 1));
    } else if (k == restore_old_value || k == restore_zero)
      identity(save_value(i));
    else if (k != saved_line)
      mix64(save_value(i));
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
    nodes(vlink(nest[i].head_field));
  }
  nodes(vlink(page_head));
  nodes(vlink(hold_head));
  for (int p = vlink(page_ins_head); p && p != page_ins_head; p = vlink(p)) {
    mix64(subtype(p));
    mix64(height(p));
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
  mix64(prefix);
  /* Check definitions as well as references, before PDF close repairs
     unresolved destinations by pointing them at the last page. */
  PDF pdf = static_pdf;
  for (int k = 1; k <= pdf->obj_ptr; k++) {
    int t = obj_type(pdf, k);
    if (t == obj_type_dest || t == obj_type_struct_dest) {
      mix64(t);
      int id = obj_info(pdf, k);
      if (id < 0)
        string_value(-id);
      else
        mix64(id);
      mix64(!!obj_dest_ptr(pdf, k));
    }
  }
}

static void emit(unsigned p, int f, uint64_t v) {
  record_entry *row = &entries[count++];
  *row = (record_entry){p, f, v, NULL, 0};
  if (p && p <= eqtb_top && is_name(p) && cs_text(p) >= STRING_OFFSET) {
    int s = cs_text(p);
    row->name = (const char *)str_string(s);
    row->length = str_length(s);
  }
}

void record_start(void) {
  if (!host_recording())
    return;
  ids = xmalloc((eqtb_top + 1) * sizeof(int));
  previous = xcalloc(eqtb_top + 1, sizeof(uint64_t));
  record_flags = xcalloc(eqtb_top + 1, 1);
  record_active = 1;
}

void record_page(void) {
  if (host_pages > 1)
    host_risks |= 16;
  host_pages = 0;
  if (!record_active) {
    host_event(7, NULL, 0, host_risks, 0, 0, 0);
    return;
  }
  record_active = 0;
  unsigned char *flags = record_flags;
  record_flags = NULL;
  static int capacity;
  if (used + CATS + 2 > capacity) {
    capacity = used + CATS + 2;
    entries = xrealloc(entries, capacity * sizeof(record_entry));
  }
  count = 0;
  for (int i = 0; i < used; i++) {
    int p = ids[i], f = flags[p];
    flags[p] = 0;
    if (previous[p] && !(f & 2) && is_name(p)) {
      emit(p, f, previous[p]);
      continue;
    }
    digest = 1469598103934665603ULL;
    logical(p, eqtb[p], p <= eqtb_size ? xeq_level[p] : 0);
    if (previous[p] != digest) {
      previous[p] = digest;
      f |= 4;
    }
    emit(p, f, digest);
  }
  used = 0;
  for (int i = 0; i < CATS; i++)
    if (cats[i].f) {
      int h = cats[i].h, n = cats[i].n;
      emit(0x80000000u + ((unsigned)h << 21) + n, cats[i].f | 4,
           get_cat_code(h, n));
      cats[i].f = 0;
    }
  digest = 1469598103934665603ULL;
  boundary();
  emit(0, 0, digest);
  emit(0, 1, links);
  links = 0;
  host_event(7, entries, count, host_risks, 0, 0, 0);
  record_flags = flags;
  record_active = 1;
}
