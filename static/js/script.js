/**
 * Family Tree Explorer - Frontend Logic
 * Communicates with the backend REST API.
 */

let familyData = [];
let generationMap = new Map();
let newlyAddedId = null;
let currentZoom = 1.0;
let currentView = "tree";
let isDragging = false;
let startX = 0;
let startY = 0;
let scrollLeft = 0;
let scrollTop = 0;

// DOM Elements
const treeContainer = document.getElementById("tree-container");
const treeViewport = document.getElementById("tree-viewport");
const directoryView = document.getElementById("directory-view");
const directoryTbody = document.getElementById("directory-tbody");
const directoryCount = document.getElementById("directory-count");
const zoomControls = document.getElementById("zoom-controls");

const memberModal = document.getElementById("member-modal");
const profileModal = document.getElementById("profile-modal");
const relfinderModal = document.getElementById("relfinder-modal");
const memberForm = document.getElementById("member-form");

const relatedSelect = document.getElementById("form-related-id");
const qaRelatedSelect = document.getElementById("qa-related-id");
const quickAddForm = document.getElementById("quick-add-form");
const themeToggleBtn = document.getElementById("btn-theme-toggle");
const relationSelect = document.getElementById("form-relation");
const genderSelect = document.getElementById("form-gender");
const aliveSelect = document.getElementById("form-alive");
const dodGroup = document.getElementById("form-dod-group");

const dobInput = document.getElementById("form-dob");
const dobPicker = document.getElementById("form-dob-picker");
const dodInput = document.getElementById("form-dod");
const dodPicker = document.getElementById("form-dod-picker");

const searchInput = document.getElementById("tree-search");
const searchClearBtn = document.getElementById("search-clear-btn");
const filterGender = document.getElementById("filter-gender");
const filterStatus = document.getElementById("filter-status");

// =========================================================
// TOAST NOTIFICATIONS
// =========================================================
function showToast(message, type = "success") {
    const container = document.getElementById("toast-container");
    if (!container) return;

    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.innerHTML = `
        <i class="fa-solid ${type === "success" ? "fa-circle-check" : "fa-circle-exclamation"}"></i>
        <span>${escapeHtml(message)}</span>
    `;

    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = "0";
        toast.style.transform = "translateY(16px)";
        setTimeout(() => toast.remove(), 260);
    }, 3200);
}

// =========================================================
// API CALLS
// =========================================================

function updateLocalStats() {
    const total = familyData.length;
    const males = familyData.filter(m => m.gender === "Male").length;
    const females = familyData.filter(m => m.gender === "Female").length;
    const inLaws = familyData.filter(m =>
        ["son-in-law", "son in law", "daughter-in-law", "daughter in law"].includes(
            (m.relation || "").toLowerCase().trim()
        )
    ).length;
    const maxGen = generationMap.size ? Math.max(...generationMap.values()) : 0;
    const livingAges = familyData.filter(
        m => (m.alive ?? 1) === 1 && m.age !== null && m.age !== undefined
    );
    const avgAge = livingAges.length
        ? Math.round((livingAges.reduce((acc, m) => acc + m.age, 0) / livingAges.length) * 10) / 10
        : null;

    document.getElementById("stat-total").textContent = total;
    document.getElementById("stat-males").textContent = males;
    document.getElementById("stat-females").textContent = females;
    document.getElementById("stat-inlaws").textContent = inLaws;
    document.getElementById("stat-generations").textContent = maxGen;
    document.getElementById("stat-avgage").textContent = avgAge !== null ? `${avgAge}y` : "—";
}

function syncAllViews(highlightId = null) {
    newlyAddedId = highlightId;
    computeGenerations();
    updateRelatedSelect();
    updateRelationshipDropdowns();
    renderTree();
    renderDirectory();
    applyFilters();
    updateLocalStats();

    if (highlightId) {
        const card = document.getElementById(`card-${highlightId}`);
        if (card) {
            card.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
            setTimeout(() => {
                card.classList.remove("card-enter");
                if (newlyAddedId === highlightId) newlyAddedId = null;
            }, 1800);
        }
    }
}

async function fetchMembers() {
    try {
        const res = await fetch("/api/members");
        const data = await res.json();
        if (data.success) {
            familyData = data.members || [];
            syncAllViews();
            fetchStats();
        } else {
            showToast(data.message || "Could not load members", "error");
        }
    } catch (err) {
        console.error("Error fetching family members:", err);
        showToast("Error connecting to server", "error");
    }
}

async function fetchStats() {
    try {
        const res = await fetch("/api/stats");
        const data = await res.json();
        if (data.success && data.stats) {
            document.getElementById("stat-total").textContent = data.stats.total;
            document.getElementById("stat-males").textContent = data.stats.males;
            document.getElementById("stat-females").textContent = data.stats.females;
            document.getElementById("stat-inlaws").textContent = data.stats.in_laws;
            document.getElementById("stat-generations").textContent = data.stats.generations ?? 0;
            document.getElementById("stat-avgage").textContent =
                data.stats.avg_age !== null && data.stats.avg_age !== undefined
                    ? `${data.stats.avg_age}y`
                    : "—";
        }
    } catch (err) {
        console.error("Error fetching stats:", err);
    }
}

// =========================================================
// RELATION, GENDER & DATE PICKER HELPERS
// =========================================================
function inferGenderFromRelation(relation) {
    const rel = (relation || "").toLowerCase().trim();
    if (["husband", "son", "father", "brother", "son-in-law", "son in law"].includes(rel)) {
        return "Male";
    }
    if (["wife", "daughter", "mother", "sister", "daughter-in-law", "daughter in law"].includes(rel)) {
        return "Female";
    }
    return "Other";
}

if (relationSelect && genderSelect) {
    relationSelect.addEventListener("change", () => {
        const inferred = inferGenderFromRelation(relationSelect.value);
        if (inferred !== "Other") {
            genderSelect.value = inferred;
        }
    });
}

function toggleDodVisibility() {
    if (!aliveSelect || !dodGroup) return;
    const isDeceased = aliveSelect.value === "0";
    dodGroup.classList.toggle("hidden", !isDeceased);
}

aliveSelect?.addEventListener("change", toggleDodVisibility);

function syncDatePicker(textEl, pickerEl) {
    if (!textEl || !pickerEl) return;
    pickerEl.addEventListener("change", () => {
        if (pickerEl.value) {
            textEl.value = pickerEl.value;
        }
    });
    textEl.addEventListener("input", () => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(textEl.value.trim())) {
            pickerEl.value = textEl.value.trim();
        } else {
            pickerEl.value = "";
        }
    });
}

syncDatePicker(dobInput, dobPicker);
syncDatePicker(dodInput, dodPicker);

// =========================================================
// DROPDOWN POPULATION
// =========================================================
function updateRelatedSelect(selectedId = null, excludeId = null) {
    if (relatedSelect) {
        relatedSelect.innerHTML = `<option value="">-- None (Root / Starting Member) --</option>`;
        familyData.forEach(member => {
            if (excludeId && member.id === Number(excludeId)) return;
            const opt = document.createElement("option");
            opt.value = member.id;
            opt.textContent = `${member.name} (${member.relation || "Member"})`;
            if (selectedId && Number(selectedId) === member.id) {
                opt.selected = true;
            }
            relatedSelect.appendChild(opt);
        });
    }

    if (qaRelatedSelect) {
        const prevQa = qaRelatedSelect.value;
        qaRelatedSelect.innerHTML = `<option value="">Root / Independent</option>`;
        familyData.forEach(member => {
            const opt = document.createElement("option");
            opt.value = member.id;
            opt.textContent = `Under ${member.name}`;
            if (prevQa && Number(prevQa) === member.id) {
                opt.selected = true;
            }
            qaRelatedSelect.appendChild(opt);
        });
        if (!prevQa && familyData.length > 0 && !qaRelatedSelect.value) {
            qaRelatedSelect.value = String(familyData[0].id);
        }
    }
}

function updateRelationshipDropdowns() {
    const fromSel = document.getElementById("rel-from");
    const toSel = document.getElementById("rel-to");
    if (!fromSel || !toSel) return;

    const prevFrom = fromSel.value;
    const prevTo = toSel.value;
    fromSel.innerHTML = "";
    toSel.innerHTML = "";

    familyData.forEach((m, idx) => {
        const label = `${m.name} (${m.relation || "Member"})`;
        const opt1 = new Option(label, m.id);
        const opt2 = new Option(label, m.id);
        fromSel.appendChild(opt1);
        toSel.appendChild(opt2);
        if (!prevFrom && idx === 0) opt1.selected = true;
        if (!prevTo && idx === familyData.length - 1) opt2.selected = true;
    });

    if (prevFrom && familyData.some(m => String(m.id) === prevFrom)) fromSel.value = prevFrom;
    if (prevTo && familyData.some(m => String(m.id) === prevTo)) toSel.value = prevTo;
}

// =========================================================
// GENEALOGY GRAPH HELPERS
// =========================================================
function isSpouseRelation(relation) {
    if (!relation) return false;
    const r = relation.toLowerCase().trim();
    return [
        "wife",
        "husband",
        "spouse",
        "son-in-law",
        "son in law",
        "daughter-in-law",
        "daughter in law",
    ].includes(r);
}

function computeGenerations() {
    generationMap = new Map();
    const byId = new Map(familyData.map(m => [m.id, m]));

    function getGen(id, visiting = new Set()) {
        if (generationMap.has(id)) return generationMap.get(id);
        if (visiting.has(id)) return 1;
        visiting.add(id);

        const m = byId.get(id);
        if (!m || m.related_id === null || m.related_id === undefined || !byId.has(m.related_id)) {
            generationMap.set(id, 1);
            return 1;
        }

        const parentGen = getGen(m.related_id, visiting);
        const gen = isSpouseRelation(m.relation) ? parentGen : parentGen + 1;
        generationMap.set(id, gen);
        return gen;
    }

    familyData.forEach(m => getGen(m.id));
}

function findSpouse(person) {
    if (!person) return null;

    let spouse = familyData.find(
        m => m.id !== person.id && m.related_id === person.id && isSpouseRelation(m.relation)
    );
    if (spouse) return spouse;

    if (isSpouseRelation(person.relation) && person.related_id) {
        spouse = familyData.find(m => m.id === person.related_id);
        if (spouse) return spouse;
    }

    if (person.gender === "Female" || person.relation?.toLowerCase() === "daughter") {
        spouse = familyData.find(m => {
            const r = m.relation?.toLowerCase().trim();
            return (
                (r === "son-in-law" || r === "son in law") &&
                (m.related_id === person.id || (person.related_id && m.related_id === person.related_id))
            );
        });
        if (spouse && spouse.id !== person.id) return spouse;
    }

    if (person.gender === "Male" || person.relation?.toLowerCase() === "son") {
        spouse = familyData.find(m => {
            const r = m.relation?.toLowerCase().trim();
            return (
                (r === "daughter-in-law" || r === "daughter in law") &&
                (m.related_id === person.id || (person.related_id && m.related_id === person.related_id))
            );
        });
        if (spouse && spouse.id !== person.id) return spouse;
    }

    return null;
}

function findChildren(person, spouse, renderedSet) {
    const parentIds = [person.id];
    if (spouse) parentIds.push(spouse.id);

    return familyData.filter(member => {
        if (renderedSet.has(member.id)) return false;
        if (member.id === person.id || (spouse && member.id === spouse.id)) return false;
        if (parentIds.includes(member.related_id) && isSpouseRelation(member.relation)) return false;
        return parentIds.includes(member.related_id);
    });
}

function getRootMembers() {
    if (familyData.length === 0) return [];

    const potentialRoots = familyData.filter(m => {
        if (m.related_id === null || m.related_id === undefined) return true;
        return !familyData.some(parent => parent.id === m.related_id);
    });

    const roots = [];
    const spouseSet = new Set();

    potentialRoots.forEach(member => {
        if (spouseSet.has(member.id)) return;
        const spouse = findSpouse(member);
        if (spouse) spouseSet.add(spouse.id);
        roots.push(member);
    });

    if (roots.length === 0 && familyData.length > 0) {
        roots.push(familyData[0]);
    }
    return roots;
}

function getInitials(name) {
    return (name || "?")
        .trim()
        .split(/\s+/)
        .map(n => n[0])
        .slice(0, 2)
        .join("")
        .toUpperCase();
}

function isSafePhotoUrl(url) {
    if (!url) return false;
    return /^(https?:\/\/|data:image\/)/i.test(url.trim());
}

function renderAvatarContent(member) {
    const initials = escapeHtml(getInitials(member.name));
    if (isSafePhotoUrl(member.photo_url)) {
        const safeUrl = escapeHtml(member.photo_url.trim());
        return `<img src="${safeUrl}" alt="${escapeHtml(member.name)}" onerror="this.remove();"><span>${initials}</span>`;
    }
    return initials;
}

function formatLifespan(member) {
    const dob = member.dob || "";
    const dod = member.dod || "";
    const ageTag = member.age !== null && member.age !== undefined ? ` (${member.age} yrs)` : "";
    if (member.alive === 0) {
        if (dob && dod) return `${dob} – ${dod}${ageTag}`;
        if (dob) return `b. ${dob} · Deceased`;
        return dod ? `d. ${dod}` : "Deceased";
    }
    if (dob) return `${dob}${ageTag}`;
    return "Living";
}

// =========================================================
// CARD & TREE RENDERING
// =========================================================
function createCard(member) {
    const card = document.createElement("div");
    const genderClass = (member.gender || "male").toLowerCase();
    const relLower = (member.relation || "").toLowerCase();
    const isInLaw = relLower.includes("law");
    const gen = generationMap.get(member.id) || 1;

    card.className = `member-card ${genderClass} ${isInLaw ? "in-law" : ""} ${member.alive === 0 ? "deceased" : ""} ${newlyAddedId === member.id ? "card-enter" : ""}`;
    card.id = `card-${member.id}`;
    card.setAttribute("data-id", member.id);
    card.setAttribute("data-gender", member.gender || "");
    card.setAttribute("data-alive", String(member.alive ?? 1));
    card.setAttribute(
        "data-search",
        [member.name, member.relation, member.occupation, member.location, member.bio]
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
    );

    const subLine = [member.occupation, member.location].filter(Boolean).join(" · ");

    card.innerHTML = `
        <span class="gen-chip">Gen ${gen}</span>
        <div class="card-top">
            <div class="card-avatar">${renderAvatarContent(member)}</div>
            <div class="card-info">
                <div class="card-name" title="${escapeHtml(member.name)}">${escapeHtml(member.name)}</div>
                <span class="relation-badge">${escapeHtml(member.relation || "Member")}</span>
            </div>
        </div>

        <div class="card-details" title="Birth / Age">
            <i class="fa-solid fa-calendar-days"></i>
            <span>${escapeHtml(formatLifespan(member))}</span>
        </div>

        ${
            subLine
                ? `<div class="card-details" title="${escapeHtml(subLine)}">
                       <i class="fa-solid fa-briefcase"></i>
                       <span>${escapeHtml(subLine)}</span>
                   </div>`
                : ""
        }

        <div class="card-actions">
            <button class="action-btn add-btn" title="Add relative under ${escapeHtml(member.name)}" onclick="quickAddRelative(${member.id})">
                <i class="fa-solid fa-plus"></i>
            </button>
            <button class="action-btn" title="View profile" onclick="viewMemberProfile(${member.id})">
                <i class="fa-solid fa-eye"></i>
            </button>
            <button class="action-btn" title="Edit member" onclick="openEditMember(${member.id})">
                <i class="fa-solid fa-pen"></i>
            </button>
            <button class="action-btn del-btn" title="Delete member" onclick="confirmDeleteMember(${member.id})">
                <i class="fa-solid fa-trash"></i>
            </button>
        </div>
    `;

    // Hide fallback initials if image loads properly
    const img = card.querySelector(".card-avatar img");
    if (img) {
        const span = card.querySelector(".card-avatar span");
        if (span) span.style.display = "none";
        img.addEventListener("error", () => {
            if (span) span.style.display = "inline";
        });
    }

    card.addEventListener("click", e => {
        if (e.target.closest(".action-btn")) return;
        viewMemberProfile(member.id);
    });

    return card;
}

function createFamily(primaryPerson, renderedSet = new Set()) {
    if (renderedSet.has(primaryPerson.id)) return null;
    renderedSet.add(primaryPerson.id);

    const family = document.createElement("div");
    family.className = "family-branch";

    const couple = document.createElement("div");
    couple.className = "couple";

    const spouse = findSpouse(primaryPerson);
    if (spouse) renderedSet.add(spouse.id);

    couple.appendChild(createCard(primaryPerson));

    if (spouse) {
        const line = document.createElement("div");
        line.className = "spouse-line";
        couple.appendChild(line);
        couple.appendChild(createCard(spouse));
    }

    family.appendChild(couple);

    const children = findChildren(primaryPerson, spouse, renderedSet);
    if (children.length > 0) {
        const childrenContainer = document.createElement("div");
        childrenContainer.className = "children";

        children.forEach(child => {
            const childBranch = createFamily(child, renderedSet);
            if (childBranch) childrenContainer.appendChild(childBranch);
        });

        if (childrenContainer.children.length > 0) {
            family.appendChild(childrenContainer);
        }
    }

    return family;
}

function renderTree() {
    if (!treeContainer) return;
    treeContainer.innerHTML = "";

    if (familyData.length === 0) {
        treeContainer.innerHTML = `
            <div style="color: #cbd5e1; text-align: center; padding: 48px 24px;">
                <i class="fa-solid fa-tree" style="font-size: 3.2rem; margin-bottom: 16px; opacity: 0.5;"></i>
                <h2>Your Family Tree is Empty</h2>
                <p style="margin-top: 8px; color: #94a3b8;">Click <strong>Add Member</strong>, <strong>Sample</strong>, or <strong>Import</strong> to start building your tree.</p>
            </div>
        `;
        return;
    }

    const roots = getRootMembers();
    const renderedSet = new Set();

    roots.forEach(root => {
        const branch = createFamily(root, renderedSet);
        if (branch) treeContainer.appendChild(branch);
    });

    familyData.forEach(member => {
        if (!renderedSet.has(member.id)) {
            const branch = createFamily(member, renderedSet);
            if (branch) treeContainer.appendChild(branch);
        }
    });
}

// =========================================================
// DIRECTORY TABLE VIEW
// =========================================================
function renderDirectory(filteredMembers = null) {
    if (!directoryTbody) return;
    const rows = filteredMembers || familyData;
    if (directoryCount) directoryCount.textContent = String(rows.length);

    if (rows.length === 0) {
        directoryTbody.innerHTML = `
            <tr>
                <td colspan="8" style="text-align: center; color: #64748b; padding: 32px;">
                    No matching family members found.
                </td>
            </tr>
        `;
        return;
    }

    const byId = new Map(familyData.map(m => [m.id, m]));
    directoryTbody.innerHTML = rows
        .map(m => {
            const genderCls = (m.gender || "male").toLowerCase();
            const gen = generationMap.get(m.id) || 1;
            const related = m.related_id ? byId.get(m.related_id) : null;
            const occLoc = [m.occupation, m.location].filter(Boolean).join(" · ") || "—";
            return `
                <tr onclick="viewMemberProfile(${m.id})">
                    <td>
                        <div class="dir-member-cell">
                            <div class="dir-avatar ${genderCls}">${escapeHtml(getInitials(m.name))}</div>
                            <div>
                                <strong>${escapeHtml(m.name)}</strong>
                                <div style="font-size: 0.72rem; color: #64748b;">#${m.id} · ${escapeHtml(m.gender)}</div>
                            </div>
                        </div>
                    </td>
                    <td><span class="relation-badge">${escapeHtml(m.relation)}</span></td>
                    <td>Gen ${gen}</td>
                    <td>${escapeHtml(formatLifespan(m))}</td>
                    <td>${escapeHtml(occLoc)}</td>
                    <td>${related ? escapeHtml(related.name) : "Root"}</td>
                    <td>
                        <span class="status-pill ${m.alive === 1 ? "living" : "deceased"}">
                            ${m.alive === 1 ? "Living" : "Deceased"}
                        </span>
                    </td>
                    <td onclick="event.stopPropagation()">
                        <div class="row-actions">
                            <button class="action-btn add-btn" title="Add relative" onclick="quickAddRelative(${m.id})"><i class="fa-solid fa-plus"></i></button>
                            <button class="action-btn" title="Edit" onclick="openEditMember(${m.id})"><i class="fa-solid fa-pen"></i></button>
                            <button class="action-btn del-btn" title="Delete" onclick="confirmDeleteMember(${m.id})"><i class="fa-solid fa-trash"></i></button>
                        </div>
                    </td>
                </tr>
            `;
        })
        .join("");
}

// =========================================================
// VIEW SWITCHING & FILTERING
// =========================================================
function setView(view) {
    currentView = view;
    const isTree = view === "tree";
    treeViewport?.classList.toggle("hidden", !isTree);
    directoryView?.classList.toggle("hidden", isTree);
    zoomControls?.classList.toggle("hidden", !isTree);
    document.getElementById("view-tree-btn")?.classList.toggle("active", isTree);
    document.getElementById("view-table-btn")?.classList.toggle("active", !isTree);
}

document.getElementById("view-tree-btn")?.addEventListener("click", () => setView("tree"));
document.getElementById("view-table-btn")?.addEventListener("click", () => setView("table"));

function applyFilters() {
    const q = (searchInput?.value || "").toLowerCase().trim();
    const g = filterGender?.value || "";
    const s = filterStatus?.value || "";

    searchClearBtn?.classList.toggle("hidden", q === "");

    const hasActiveFilter = q !== "" || g !== "" || s !== "";
    const cards = document.querySelectorAll(".member-card");
    cards.forEach(card => {
        if (!hasActiveFilter) {
            card.classList.remove("search-match", "search-dim");
            return;
        }
        const hay = card.getAttribute("data-search") || "";
        const cg = card.getAttribute("data-gender") || "";
        const cs = card.getAttribute("data-alive") || "";

        const matchQ = !q || hay.includes(q);
        const matchG = !g || cg === g;
        const matchS = !s || cs === s;

        if (matchQ && matchG && matchS) {
            card.classList.add("search-match");
            card.classList.remove("search-dim");
        } else {
            card.classList.remove("search-match");
            card.classList.add("search-dim");
        }
    });

    const filteredRows = familyData.filter(m => {
        const hay = [m.name, m.relation, m.occupation, m.location, m.bio].filter(Boolean).join(" ").toLowerCase();
        const matchQ = !q || hay.includes(q);
        const matchG = !g || m.gender === g;
        const matchS = !s || String(m.alive ?? 1) === s;
        return matchQ && matchG && matchS;
    });
    renderDirectory(filteredRows);
}

searchInput?.addEventListener("input", applyFilters);
filterGender?.addEventListener("change", applyFilters);
filterStatus?.addEventListener("change", applyFilters);

searchClearBtn?.addEventListener("click", () => {
    searchInput.value = "";
    applyFilters();
});

// =========================================================
// MODAL & CRUD ACTIONS
// =========================================================
function openAddModal() {
    document.getElementById("modal-title").innerHTML = `<i class="fa-solid fa-user-plus"></i> Add Family Member`;
    document.getElementById("edit-member-id").value = "";
    memberForm.reset();
    dobPicker.value = "";
    dodPicker.value = "";
    toggleDodVisibility();
    updateRelatedSelect();
    memberModal.classList.add("active");
    setTimeout(() => document.getElementById("form-name")?.focus(), 80);
}

function openEditMember(id) {
    const member = familyData.find(m => m.id === id);
    if (!member) return;

    closeModal();
    document.getElementById("modal-title").innerHTML = `<i class="fa-solid fa-pen-to-square"></i> Edit Member`;
    document.getElementById("edit-member-id").value = member.id;
    document.getElementById("form-name").value = member.name || "";
    document.getElementById("form-gender").value = member.gender || "Male";
    document.getElementById("form-relation").value = member.relation || "";
    document.getElementById("form-dob").value = member.dob || "";
    dobPicker.value = /^\d{4}-\d{2}-\d{2}$/.test(member.dob || "") ? member.dob : "";
    document.getElementById("form-alive").value = String(member.alive ?? 1);
    document.getElementById("form-dod").value = member.dod || "";
    dodPicker.value = /^\d{4}-\d{2}-\d{2}$/.test(member.dod || "") ? member.dod : "";
    document.getElementById("form-occupation").value = member.occupation || "";
    document.getElementById("form-location").value = member.location || "";
    document.getElementById("form-photo-url").value = member.photo_url || "";
    document.getElementById("form-bio").value = member.bio || "";

    toggleDodVisibility();
    updateRelatedSelect(member.related_id, member.id);
    memberModal.classList.add("active");
}

function quickAddRelative(parentId) {
    closeModal();
    openAddModal();
    updateRelatedSelect(parentId);
}

function closeModal() {
    memberModal?.classList.remove("active");
    profileModal?.classList.remove("active");
    relfinderModal?.classList.remove("active");
}

function focusMemberInTree(id) {
    closeModal();
    setView("tree");
    const card = document.getElementById(`card-${id}`);
    if (card) {
        card.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
        card.classList.add("search-match");
        setTimeout(() => applyFilters(), 1600);
    }
}

function viewMemberProfile(id) {
    const member = familyData.find(m => m.id === id);
    if (!member) return;

    const spouse = findSpouse(member);
    const parent =
        member.related_id && !isSpouseRelation(member.relation)
            ? familyData.find(m => m.id === member.related_id)
            : null;
    const children = familyData.filter(
        m => m.related_id === member.id && !isSpouseRelation(m.relation)
    );
    const siblings = parent
        ? familyData.filter(
              m =>
                  m.id !== member.id &&
                  m.related_id === parent.id &&
                  !isSpouseRelation(m.relation)
          )
        : [];

    const gen = generationMap.get(member.id) || 1;
    const genderClass = (member.gender || "male").toLowerCase();
    const avatarBg =
        member.gender === "Female"
            ? "linear-gradient(135deg, #ec4899, #be185d)"
            : member.gender === "Other"
            ? "linear-gradient(135deg, #14b8a6, #0f766e)"
            : "linear-gradient(135deg, #3b82f6, #1d4ed8)";

    const body = document.getElementById("profile-body");
    body.innerHTML = `
        <div class="profile-avatar-large ${genderClass}" style="background: ${avatarBg}">
            ${renderAvatarContent(member)}
        </div>
        <div class="profile-name">${escapeHtml(member.name)}</div>
        <div class="profile-relation">
            <span class="relation-badge">${escapeHtml(member.relation)}</span>
            <span class="status-pill ${member.alive === 1 ? "living" : "deceased"}">
                Gen ${gen} · ${member.alive === 1 ? "Living" : "Deceased"}
            </span>
        </div>

        <div class="profile-meta-grid">
            <div class="profile-meta-item">
                <small>Gender</small>
                <span>${escapeHtml(member.gender)}</span>
            </div>
            <div class="profile-meta-item">
                <small>Birth Date &amp; Age</small>
                <span>${member.dob ? escapeHtml(member.dob) : "Unknown"}${member.age !== null && member.age !== undefined ? ` (${member.age} yrs)` : ""}</span>
            </div>
            ${
                member.alive === 0
                    ? `<div class="profile-meta-item">
                           <small>Date of Passing</small>
                           <span>${member.dod ? escapeHtml(member.dod) : "Unknown"}</span>
                       </div>`
                    : ""
            }
            <div class="profile-meta-item">
                <small>Occupation</small>
                <span>${member.occupation ? escapeHtml(member.occupation) : "Not listed"}</span>
            </div>
            <div class="profile-meta-item">
                <small>Location</small>
                <span>${member.location ? escapeHtml(member.location) : "Not listed"}</span>
            </div>
            <div class="profile-meta-item">
                <small>Spouse</small>
                <span>${
                    spouse
                        ? `<button class="profile-link-chip" onclick="viewMemberProfile(${spouse.id})">${escapeHtml(spouse.name)}</button>`
                        : "None"
                }</span>
            </div>
            <div class="profile-meta-item">
                <small>Parent / Root Link</small>
                <span>${
                    parent
                        ? `<button class="profile-link-chip" onclick="viewMemberProfile(${parent.id})">${escapeHtml(parent.name)}</button>`
                        : "Root / None"
                }</span>
            </div>
        </div>

        ${member.bio ? `<div class="profile-bio"><p>${escapeHtml(member.bio)}</p></div>` : ""}

        ${
            siblings.length > 0
                ? `<div class="profile-section">
                       <small>Siblings (${siblings.length})</small>
                       <div class="profile-chip-list">
                           ${siblings.map(s => `<button class="profile-link-chip" onclick="viewMemberProfile(${s.id})">${escapeHtml(s.name)}</button>`).join("")}
                       </div>
                   </div>`
                : ""
        }

        ${
            children.length > 0
                ? `<div class="profile-section">
                       <small>Children (${children.length})</small>
                       <div class="profile-chip-list">
                           ${children.map(c => `<button class="profile-link-chip" onclick="viewMemberProfile(${c.id})">${escapeHtml(c.name)}</button>`).join("")}
                       </div>
                   </div>`
                : ""
        }

        <div class="profile-actions-bar">
            <button class="btn btn-secondary modal-cancel-style btn-sm" onclick="focusMemberInTree(${member.id})">
                <i class="fa-solid fa-crosshairs"></i> Locate
            </button>
            <button class="btn btn-secondary modal-cancel-style btn-sm" onclick="quickAddRelative(${member.id})">
                <i class="fa-solid fa-user-plus"></i> Add Relative
            </button>
            <button class="btn btn-primary btn-sm" onclick="openEditMember(${member.id})">
                <i class="fa-solid fa-pen"></i> Edit
            </button>
        </div>
    `;

    const img = body.querySelector(".profile-avatar-large img");
    if (img) {
        const span = body.querySelector(".profile-avatar-large span");
        if (span) span.style.display = "none";
        img.addEventListener("error", () => {
            if (span) span.style.display = "inline";
        });
    }

    profileModal.classList.add("active");
}

async function confirmDeleteMember(id) {
    const member = familyData.find(m => m.id === id);
    const name = member ? member.name : "this member";
    if (!confirm(`Are you sure you want to delete ${name}?`)) return;

    const snapshot = [...familyData];
    familyData = familyData.filter(m => m.id !== id);
    syncAllViews();

    try {
        const res = await fetch(`/api/members/${id}`, { method: "DELETE" });
        const data = await res.json();
        if (data.success) {
            const extra = data.relinked_count ? ` (${data.relinked_count} child link preserved)` : "";
            showToast(`Deleted ${name}${extra}`);
            fetchMembers();
        } else {
            familyData = snapshot;
            syncAllViews();
            showToast(data.message || "Failed to delete member", "error");
        }
    } catch (err) {
        familyData = snapshot;
        syncAllViews();
        showToast("Error communicating with server", "error");
    }
}

// =========================================================
// INSTANT QUICK-ADD & MODAL FORM SUBMISSION
// =========================================================
if (quickAddForm) {
    quickAddForm.addEventListener("submit", async e => {
        e.preventDefault();
        const nameEl = document.getElementById("qa-name");
        const relEl = document.getElementById("qa-relation");
        const relIdEl = document.getElementById("qa-related-id");
        const dobEl = document.getElementById("qa-dob");

        const name = nameEl.value.trim();
        if (!name) return;

        const relation = relEl.value || "Son";
        const inferred = inferGenderFromRelation(relation);
        const payload = {
            name,
            gender: inferred === "Other" ? "Male" : inferred,
            relation,
            dob: dobEl.value.trim(),
            alive: 1,
            related_id: relIdEl.value || null,
        };

        try {
            const res = await fetch("/api/members", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (data.success && data.member) {
                nameEl.value = "";
                dobEl.value = "";
                familyData.push(data.member);
                syncAllViews(data.member.id);
                fetchStats();
                if (relation === "Father" || relation === "Mother") {
                    fetchMembers();
                }
                showToast(`${data.member.name} added`);
                nameEl.focus();
            } else {
                showToast(data.message || "Could not add member", "error");
            }
        } catch (err) {
            showToast("Error adding member", "error");
        }
    });
}

if (memberForm) {
    memberForm.addEventListener("submit", async e => {
        e.preventDefault();

        const editId = document.getElementById("edit-member-id").value;
        const alive = Number(document.getElementById("form-alive").value);
        const payload = {
            name: document.getElementById("form-name").value.trim(),
            gender: document.getElementById("form-gender").value,
            relation: document.getElementById("form-relation").value,
            dob: document.getElementById("form-dob").value.trim(),
            dod: alive === 0 ? document.getElementById("form-dod").value.trim() : "",
            alive,
            related_id: document.getElementById("form-related-id").value || null,
            occupation: document.getElementById("form-occupation").value.trim(),
            location: document.getElementById("form-location").value.trim(),
            photo_url: document.getElementById("form-photo-url").value.trim(),
            bio: document.getElementById("form-bio").value.trim(),
        };

        try {
            const url = editId ? `/api/members/${editId}` : `/api/members`;
            const method = editId ? "PUT" : "POST";

            const res = await fetch(url, {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });

            const data = await res.json();
            if (data.success && data.member) {
                showToast(editId ? "Member updated" : "Member saved");
                closeModal();
                if (editId) {
                    const idx = familyData.findIndex(m => m.id === Number(editId));
                    if (idx !== -1) familyData[idx] = data.member;
                    syncAllViews(data.member.id);
                } else {
                    familyData.push(data.member);
                    syncAllViews(data.member.id);
                }
                if (payload.relation === "Father" || payload.relation === "Mother") {
                    fetchMembers();
                } else {
                    fetchStats();
                }
            } else {
                showToast(data.message || "Error saving member", "error");
            }
        } catch (err) {
            showToast("Error saving member", "error");
        }
    });
}

// =========================================================
// RELATIONSHIP FINDER
// =========================================================
document.getElementById("btn-open-relfinder")?.addEventListener("click", () => {
    if (familyData.length < 2) {
        showToast("Add at least two members to find relationships", "error");
        return;
    }
    updateRelationshipDropdowns();
    document.getElementById("relfinder-result")?.classList.add("hidden");
    relfinderModal?.classList.add("active");
});

document.getElementById("btn-find-relationship")?.addEventListener("click", async () => {
    const fromId = document.getElementById("rel-from")?.value;
    const toId = document.getElementById("rel-to")?.value;
    const resultBox = document.getElementById("relfinder-result");
    if (!fromId || !toId || !resultBox) return;

    try {
        const res = await fetch(`/api/relationship?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(toId)}`);
        const data = await res.json();
        resultBox.classList.remove("hidden");
        if (!data.found) {
            resultBox.innerHTML = `<p style="color: #64748b; font-size: 0.85rem;">${escapeHtml(data.message || "No connection found.")}</p>`;
            return;
        }
        const chainHtml = data.steps
            .map((step, i) => {
                const arrow =
                    i === 0
                        ? ""
                        : `<span class="rel-edge-pill"><i class="fa-solid fa-arrow-right"></i> ${escapeHtml(step.edge)}</span>`;
                return `${arrow}<span class="rel-step-node">${escapeHtml(step.member.name)}</span>`;
            })
            .join("");

        resultBox.innerHTML = `
            <div class="rel-summary-banner">${escapeHtml(data.summary)}</div>
            <div class="rel-path-chain">${chainHtml}</div>
        `;
    } catch (err) {
        showToast("Error computing relationship", "error");
    }
});

// =========================================================
// ZOOM, PAN & KEYBOARD SHORTCUTS
// =========================================================
function applyZoom(delta = 0, exact = null) {
    if (exact !== null) {
        currentZoom = exact;
    } else {
        currentZoom = Math.min(Math.max(currentZoom + delta, 0.35), 2.0);
    }
    treeContainer.style.transform = `scale(${currentZoom})`;
    document.getElementById("zoom-reset").textContent = `${Math.round(currentZoom * 100)}%`;
}

document.getElementById("zoom-in")?.addEventListener("click", () => applyZoom(0.1));
document.getElementById("zoom-out")?.addEventListener("click", () => applyZoom(-0.1));
document.getElementById("zoom-reset")?.addEventListener("click", () => applyZoom(0, 1.0));
document.getElementById("tree-center")?.addEventListener("click", () => {
    applyZoom(0, 1.0);
    treeViewport.scrollTo({
        left: Math.max(0, (treeContainer.offsetWidth - treeViewport.clientWidth) / 2),
        top: 0,
        behavior: "smooth",
    });
});

treeViewport?.addEventListener(
    "wheel",
    e => {
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            applyZoom(e.deltaY < 0 ? 0.08 : -0.08);
        }
    },
    { passive: false }
);

treeViewport?.addEventListener("mousedown", e => {
    if (e.target.closest(".member-card") || e.target.closest("button")) return;
    isDragging = true;
    startX = e.pageX - treeViewport.offsetLeft;
    startY = e.pageY - treeViewport.offsetTop;
    scrollLeft = treeViewport.scrollLeft;
    scrollTop = treeViewport.scrollTop;
});

window.addEventListener("mouseup", () => {
    isDragging = false;
});

treeViewport?.addEventListener("mousemove", e => {
    if (!isDragging) return;
    e.preventDefault();
    const x = e.pageX - treeViewport.offsetLeft;
    const y = e.pageY - treeViewport.offsetTop;
    treeViewport.scrollLeft = scrollLeft - (x - startX);
    treeViewport.scrollTop = scrollTop - (y - startY);
});

document.addEventListener("keydown", e => {
    if (e.key === "Escape") closeModal();
    if (
        e.key === "/" &&
        !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName || "")
    ) {
        e.preventDefault();
        searchInput?.focus();
    }
});

// Close modal on backdrop click
[memberModal, profileModal, relfinderModal].forEach(modal => {
    modal?.addEventListener("click", e => {
        if (e.target === modal) closeModal();
    });
});

// =========================================================
// HEADER BUTTONS & IMPORT/EXPORT
// =========================================================
document.getElementById("btn-open-add")?.addEventListener("click", openAddModal);
document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
document.getElementById("modal-cancel-btn")?.addEventListener("click", closeModal);
document.getElementById("profile-close-btn")?.addEventListener("click", closeModal);
document.getElementById("relfinder-close-btn")?.addEventListener("click", closeModal);

document.getElementById("btn-sample-tree")?.addEventListener("click", async () => {
    if (!confirm("Load 3-generation sample family tree? (This replaces current data)")) return;
    try {
        const res = await fetch("/api/reset-sample", { method: "POST" });
        const data = await res.json();
        if (data.success) {
            showToast(data.message || "Sample family tree loaded");
            fetchMembers();
        } else {
            showToast(data.message || "Error loading sample data", "error");
        }
    } catch (err) {
        showToast("Error loading sample data", "error");
    }
});

document.getElementById("btn-clear-tree")?.addEventListener("click", async () => {
    if (!confirm("Are you sure you want to clear all members from the family tree?")) return;
    try {
        const res = await fetch("/api/clear", { method: "POST" });
        const data = await res.json();
        if (data.success) {
            showToast("Family tree cleared");
            fetchMembers();
        } else {
            showToast(data.message || "Error clearing tree", "error");
        }
    } catch (err) {
        showToast("Error clearing tree", "error");
    }
});

document.getElementById("btn-export")?.addEventListener("click", () => {
    window.location.href = "/api/export";
});

document.getElementById("btn-print")?.addEventListener("click", () => {
    setView("tree");
    window.print();
});

const importInput = document.getElementById("import-file-input");
document.getElementById("btn-import")?.addEventListener("click", () => importInput?.click());
importInput?.addEventListener("change", async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const res = await fetch("/api/import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(parsed),
        });
        const data = await res.json();
        if (data.success) {
            showToast(data.message || "Family tree imported");
            fetchMembers();
        } else {
            showToast(data.message || "Import failed", "error");
        }
    } catch (err) {
        showToast("Invalid JSON backup file", "error");
    } finally {
        importInput.value = "";
    }
});

function escapeHtml(str) {
    if (!str && str !== 0) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// =========================================================
// THEME TOGGLE (DARK / LIGHT)
// =========================================================
function applyTheme(theme) {
    const isLight = theme === "light";
    document.body.setAttribute("data-theme", isLight ? "light" : "dark");
    if (themeToggleBtn) {
        themeToggleBtn.innerHTML = isLight
            ? `<i class="fa-solid fa-moon"></i>`
            : `<i class="fa-solid fa-sun"></i>`;
        themeToggleBtn.title = isLight ? "Switch to Dark Theme" : "Switch to Light Theme";
    }
    localStorage.setItem("ft-theme", isLight ? "light" : "dark");
}

themeToggleBtn?.addEventListener("click", () => {
    const current = document.body.getAttribute("data-theme") === "light" ? "light" : "dark";
    applyTheme(current === "light" ? "dark" : "light");
});

applyTheme(localStorage.getItem("ft-theme") || "dark");

// Initial Load
fetchMembers();
