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
  host_wait |= 16;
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
static uint64_t digest;
static void mix64(uint64_t v) {
  digest = (digest ^ v) * 1099511628211ULL;
  digest ^= digest >> 31;
}
void record_word(int value) { mix64(value); }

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

static void nodes(int p) {
  for (; p; p = vlink(p)) {
    mix64(type(p));
    mix64(subtype(p));
    int kind = type(p);
    if (nodetype_has_attributes(kind) && node_attr(p)) {
      int attr = node_attr(p);
      for (int a = vlink(attr); a; a = vlink(a)) {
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
      mix64(rule_index(p));
      mix64(rule_transform(p));
      if (subtype(p) == image_rule)
        image_value(rule_index(p));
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
        mix64(pdf_annot_objnum(p));
        toks_value(pdf_annot_data(p));
        break;
      case pdf_setmatrix_node:
        toks_value(pdf_setmatrix_data(p));
        break;
      case pdf_link_state_node:
        mix64(pdf_link_state(p));
        break;
      case pdf_refobj_node:
        mix64(pdf_obj_objnum(p));
        break;
      case pdf_end_link_node:
      case save_pos_node:
      case pdf_save_node:
      case pdf_restore_node:
        break;
      case late_lua_node:
        host_risks |= risk_pending_lua;
        break;
      case user_defined_node:
        host_risks |= risk_user_node;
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
// shipout. Compare them before the backend releases those references.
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
  digest = prefix;
  mix64(obj_type_obj);
  mix64(k);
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
  prefix = digest;
}

void record_annotation(int p) {
  if (!record_flags)
    return;
  digest = prefix;
  mix64(obj_type_annot);
  mix64(pdf_annot_objnum(p));
  toks_value(pdf_annot_data(p));
  prefix = digest;
}

void record_form(int k, int p) {
  if (!record_flags)
    return;
  PDF pdf = static_pdf;
  digest = prefix;
  mix64(k);
  mix64(obj_xform_type(pdf, k));
  mix64(obj_xform_margin(pdf, k));
  toks_value(obj_xform_attr(pdf, k));
  toks_value(obj_xform_resources(pdf, k));
  nodes(p);
  prefix = digest;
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
    for (int p = vlink(page_head); p; p = vlink(p))
      mix64(p == best_page_break);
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

static void boundary(void) {
  page_builder();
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
    else if (k == insert_token && save_value(i) >= cs_token_flag) {
      mix64(cs_token_flag);
      identity(save_value(i) - cs_token_flag);
    } else if (k == saved_math) {
      host_risks |= risk_math;
    } else if (k == saved_attrlist || k == saved_boxattr) {
      int attr = save_value(i);
      for (int a = attr ? vlink(attr) : 0; a; a = vlink(a)) {
        mix64(attribute_id(a));
        mix64(attribute_value(a));
      }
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
    mix64(type(p));
    mix64(subtype(p));
    mix64(height(p));
    for (int q = vlink(page_head); q; q = vlink(q)) {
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
  mix64(prefix);
  /* Check definitions as well as references, before PDF close repairs
     unresolved destinations by pointing them at the last page. */
  PDF pdf = static_pdf;
  mix64(pdf_last_obj);
  mix64(pdf_last_annot);
  mix64(pdf_last_link);
  mix64(last_saved_box_index);
  mix64(last_saved_image_index);
  mix64(last_saved_image_pages);
  mix64(pdf->xform_count);
  mix64(pdf->ximage_count);
  if (pdf->last_thread)
    host_risks |= risk_thread;
  for (int k = 1; k <= pdf->obj_ptr; k++) {
    int t = obj_type(pdf, k);
    if (t == obj_type_ximage) {
      mix64(k);
      image_value(obj_data_ptr(pdf, k));
    }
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
  extern void record_text_tables(void), record_math_codes(void),
      record_math_tables(void);
  record_text_tables();
  record_math_codes();
  record_math_tables();
  record_fonts();
  digest = 1469598103934665603ULL;
  boundary();
  emit(0, 0, digest);
  emit(0, 1, links);
  links = 0;
  record_flags = flags;
  record_active = 1;
  host_event(7, entries, count, host_risks, 0, 0, 0);
}
