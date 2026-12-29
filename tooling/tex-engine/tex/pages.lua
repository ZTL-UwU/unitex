-- SPDX-License-Identifier: GPL-2.0-or-later
-- Install once at begindocument/end. The traversal and binary layout come
-- unchanged from the pinned engine package. A tag belongs to real lines,
-- not to the first page shipped after a paragraph is broken.
local dl = dofile("rtex-dl.lua")
local page, active = 0, 0
local attr = luatexbase.new_attribute("unitex.paragraph")
local hlist, vlist = node.id("hlist"), node.id("vlist")

local function contains(head)
    for n in node.traverse(head) do
        if n.id == hlist or n.id == vlist then
            if node.has_attribute(n, attr) == active then return true end
            if n.list and contains(n.list) then return true end
        end
    end
    return false
end

luatexbase.add_to_callback("post_linebreak_filter", function(head)
    local tag = tex.host_tag()
    if tag == 0 then return head end
    local found = false
    for n in node.traverse_id(hlist, head) do
        node.set_attribute(n, attr, tag)
        found = true
    end
    if found then
        active = tag
        local box = node.vpack(node.copy_list(head))
        local bytes = dl.paragraph_binary(box)
        node.flush_node(box)
        tex.host_list(bytes, tag, true)
    end
    return head
end, "unitex.lines")

luatexbase.add_to_callback("pre_shipout_filter", function(head)
    page = page + 1
    local tag = active ~= 0 and contains(head) and active or 0
    local bytes = dl.page_binary(head, nil, nil, page, {})
    tex.host_list(bytes, tag, false)
    return true
end, "unitex.page")
