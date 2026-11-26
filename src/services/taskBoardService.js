const { randomUUID } = require("node:crypto");
const { getAdminDatabase } = require("../config/firebaseAdmin");
const { deleteTaskAttachment, uploadTaskAttachment } = require("./taskBoardAttachmentService");
const {
    isTaskBoardCatalogAuditEnabled, isTaskBoardTaskAuditEnabled,
    transactTaskBoardCatalog, transactTaskBoardTask
} = require("../audit/businessOutbox");

const INITIAL_COLUMNS = [
    { id: "todo", name: "Por hacer", color: "blue", position: 0 },
    { id: "in-progress", name: "En progreso", color: "mint", position: 1 },
    { id: "review", name: "En revisión", color: "yellow", position: 2 },
    { id: "done", name: "Hecho", color: "mint", position: 3 }
];
const INITIAL_LABELS = [
    { id: "project", name: "Proyecto", color: "#8edfc0" },
    { id: "home", name: "Hogar", color: "#cdb4ff" },
    { id: "work", name: "Trabajo", color: "#cdb4ff" },
    { id: "personal", name: "Personal", color: "#9fc9ff" },
    { id: "purchases", name: "Compras", color: "#ffb5c5" },
    { id: "maintenance", name: "Mantenimiento", color: "#ffaaa4" }
];
const PRIORITIES = new Set(["low", "medium", "high"]);
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

function serviceError(message, statusCode = 400) {
    return Object.assign(new Error(message), { statusCode });
}

function boardRef(path = "") {
    const root = getAdminDatabase().ref("taskBoard");
    return path ? root.child(path) : root;
}

function sortByPosition(items) {
    return Object.entries(items || {})
        .map(([id, value]) => ({ id, ...value }))
        .sort((left, right) => Number(left.position || 0) - Number(right.position || 0));
}

function normalizeTask(id, value) {
    return {
        id,
        title: value.title || "",
        description: value.description || "",
        columnId: value.columnId || "",
        position: Number(value.position) || 0,
        priority: PRIORITIES.has(value.priority) ? value.priority : "medium",
        labelIds: Array.isArray(value.labelIds) ? value.labelIds : [],
        dueDate: value.dueDate || "",
        assigneeId: value.assigneeId || "",
        createdAt: value.createdAt || "",
        updatedAt: value.updatedAt || "",
        comments: Object.entries(value.comments || {}).map(([commentId, comment]) => ({
            id: commentId,
            ...comment
        })).sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
        attachments: Object.entries(value.attachments || {}).map(([attachmentId, attachment]) => ({
            id: attachmentId,
            ...attachment
        })),
        history: Object.entries(value.history || {}).map(([historyId, entry]) => ({
            id: historyId,
            ...entry
        })).sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    };
}

function normalizeName(value, label) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > 120) {
        throw serviceError(`${label} es obligatorio y no puede superar 120 caracteres.`);
    }
    return value.trim();
}

function normalizeColor(value) {
    if (typeof value !== "string" || !COLOR_PATTERN.test(value)) {
        throw serviceError("El color debe ser un valor hexadecimal válido.");
    }
    return value.toLowerCase();
}

function validateDueDate(value) {
    if (value === "" || value === null || value === undefined) return "";
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
        throw serviceError("La fecha de vencimiento no es válida.");
    }
    return value;
}

function validateTaskPayload(payload, { partial = false } = {}) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw serviceError("Los datos de la tarea no son válidos.");
    }
    const allowed = new Set(["title", "description", "columnId", "priority", "labelIds", "dueDate", "assigneeId"]);
    if (Object.keys(payload).some((key) => !allowed.has(key))) {
        throw serviceError("La solicitud contiene campos de tarea no permitidos.");
    }

    const result = {};
    if (!partial || Object.hasOwn(payload, "title")) result.title = normalizeName(payload.title, "El título");
    if (!partial || Object.hasOwn(payload, "description")) {
        if (typeof (payload.description ?? "") !== "string" || (payload.description || "").length > 5000) {
            throw serviceError("La descripción no puede superar 5000 caracteres.");
        }
        result.description = payload.description || "";
    }
    if (!partial || Object.hasOwn(payload, "columnId")) {
        result.columnId = normalizeName(payload.columnId, "La lista");
    }
    if (!partial || Object.hasOwn(payload, "priority")) {
        if (!PRIORITIES.has(payload.priority)) throw serviceError("La prioridad indicada no es válida.");
        result.priority = payload.priority;
    }
    if (!partial || Object.hasOwn(payload, "labelIds")) {
        if (!Array.isArray(payload.labelIds) ||
            payload.labelIds.some((id) => typeof id !== "string" || !id || id.length > 120)) {
            throw serviceError("Las etiquetas de la tarea no son válidas.");
        }
        result.labelIds = [...new Set(payload.labelIds)];
    }
    if (!partial || Object.hasOwn(payload, "dueDate")) result.dueDate = validateDueDate(payload.dueDate);
    if (!partial || Object.hasOwn(payload, "assigneeId")) {
        if (typeof (payload.assigneeId ?? "") !== "string" || (payload.assigneeId || "").length > 120) {
            throw serviceError("El responsable no es válido.");
        }
        result.assigneeId = payload.assigneeId || "";
    }
    return result;
}

function initializeBoard(board) {
    if (board._meta?.initialized != null) return board;
    if (!board.columns) board.columns = Object.fromEntries(INITIAL_COLUMNS.map(({ id, ...value }) => [id, value]));
    if (!board.labels) board.labels = Object.fromEntries(INITIAL_LABELS.map(({ id, ...value }) => [id, value]));
    board._meta = { ...board._meta, initialized: true };
    return board;
}

async function ensureInitialized() {
    if (isTaskBoardCatalogAuditEnabled() || isTaskBoardTaskAuditEnabled()) {
        if ((await boardRef("_meta/initialized").get()).exists()) return;
        const transaction = await boardRef().transaction((current) => initializeBoard(current || {}), undefined, false);
        if (!transaction.committed) throw serviceError("No se pudo inicializar el tablero.", 503);
        return;
    }
    const initialized = await boardRef("_meta/initialized").get();
    if (initialized.exists()) return;

    const [columns, labels] = await Promise.all([
        boardRef("columns").get(),
        boardRef("labels").get()
    ]);
    const initialData = {};
    if (!columns.exists()) {
        for (const column of INITIAL_COLUMNS) {
            const { id, ...value } = column;
            initialData[`columns/${id}`] = value;
        }
    }
    if (!labels.exists()) {
        for (const label of INITIAL_LABELS) {
            const { id, ...value } = label;
            initialData[`labels/${id}`] = value;
        }
    }
    initialData["_meta/initialized"] = true;
    if (Object.keys(initialData).length) await boardRef().update(initialData);
}

async function getMembers() {
    const snapshot = await getAdminDatabase().ref("authUsers").get();
    return Object.entries(snapshot.val() || {})
        .filter(([, user]) => user?.isActive !== false)
        .map(([id, user]) => ({
            id,
            firstName: user.firstName || "",
            lastName: user.lastName || "",
            profileImage: user.profileImage || ""
        }))
        .sort((left, right) => left.firstName.localeCompare(right.firstName));
}

async function getBoard(filters = {}) {
    await ensureInitialized();
    const [columnsSnapshot, tasksSnapshot, labelsSnapshot, members] = await Promise.all([
        boardRef("columns").get(),
        boardRef("tasks").get(),
        boardRef("labels").get(),
        getMembers()
    ]);
    const columns = sortByPosition(columnsSnapshot.val());
    const labels = Object.entries(labelsSnapshot.val() || {}).map(([id, value]) => ({ id, ...value }));
    const labelNames = new Map(labels.map((label) => [label.id, label.name.toLowerCase()]));
    const tasks = Object.entries(tasksSnapshot.val() || {})
        .map(([id, value]) => normalizeTask(id, value))
        .filter((task) => {
            const query = String(filters.search || "").trim().toLowerCase();
            if (query && !`${task.title} ${task.description}`.toLowerCase().includes(query)) return false;
            if (filters.columnId && task.columnId !== filters.columnId) return false;
            if (filters.priority && task.priority !== filters.priority) return false;
            if (filters.assigneeId && task.assigneeId !== filters.assigneeId) return false;
            if (filters.labelId && !task.labelIds.includes(filters.labelId)) return false;
            if (filters.overdue === "true" && (!task.dueDate || task.dueDate >= new Date().toISOString().slice(0, 10))) return false;
            if (filters.dueDate && task.dueDate !== filters.dueDate) return false;
            if (filters.label && !task.labelIds.some((id) => labelNames.get(id)?.includes(String(filters.label).toLowerCase()))) return false;
            return true;
        })
        .sort((left, right) => left.position - right.position);
    return { columns, tasks, labels, members };
}

async function getTask(taskId) {
    const snapshot = await boardRef(`tasks/${taskId}`).get();
    return snapshot.exists() ? normalizeTask(taskId, snapshot.val()) : null;
}

async function assertColumnExists(columnId) {
    if (!await boardRef(`columns/${columnId}`).get().then((snapshot) => snapshot.exists())) {
        throw serviceError("La lista seleccionada no existe.", 404);
    }
}

async function assertLabelsExist(labelIds) {
    const labelsSnapshot = await boardRef("labels").get();
    const labels = labelsSnapshot.val() || {};
    if (labelIds.some((id) => !labels[id])) throw serviceError("Una o más etiquetas ya no existen.", 409);
}

async function assertAssigneeExists(assigneeId) {
    if (!assigneeId) return;
    const member = await getAdminDatabase().ref(`authUsers/${assigneeId}`).get();
    if (!member.exists() || member.val()?.isActive === false) {
        throw serviceError("El responsable seleccionado no está disponible.", 400);
    }
}

function validateTaskReferences(board, root, changes) {
    if (changes.columnId && !Object.hasOwn(board.columns || {}, changes.columnId)) {
        throw serviceError("La lista seleccionada no existe.", 404);
    }
    if (changes.labelIds && changes.labelIds.some((id) => !Object.hasOwn(board.labels || {}, id))) {
        throw serviceError("Una o más etiquetas ya no existen.", 409);
    }
    if (changes.assigneeId) {
        const users = root.authUsers || {};
        if (!Object.hasOwn(users, changes.assigneeId) || users[changes.assigneeId]?.isActive === false) {
            throw serviceError("El responsable seleccionado no está disponible.", 400);
        }
    }
}

function taskHistory(actor, text, now) {
    return {
        text, actorId: actor.id, actorName: `${actor.firstName} ${actor.lastName}`.trim(), createdAt: now
    };
}

function tasksInColumn(tasks, columnId, excludedId) {
    return Object.entries(tasks).filter(([id, task]) => id !== excludedId && task?.columnId === columnId)
        .sort((left, right) => Number(left[1].position || 0) - Number(right[1].position || 0));
}

function retainTaskAttachment(root, taskId, attachmentId, attachment, now) {
    if (typeof attachment?.path !== "string" || !attachment.path) {
        throw serviceError("El archivo adjunto no tiene una ruta válida para su conservación.", 409);
    }
    root.retainedTaskBoardAttachments = root.retainedTaskBoardAttachments || {};
    if (Object.hasOwn(root.retainedTaskBoardAttachments, attachmentId)) {
        throw serviceError("El archivo adjunto ya está pendiente de conciliación.", 409);
    }
    root.retainedTaskBoardAttachments = {
        ...root.retainedTaskBoardAttachments,
        [attachmentId]: { taskId, path: attachment.path, retainedAt: now }
    };
}

async function createColumn(payload, actor) {
    if (isTaskBoardCatalogAuditEnabled()) {
        const name = normalizeName(payload?.name, "El nombre de la lista");
        const color = normalizeColor(payload?.color ?? "#9fc9ff");
        const id = randomUUID();
        return transactTaskBoardCatalog({ targetId: id, actorId: actor?.id, action: "task_board.column.created",
            change: (board) => {
                initializeBoard(board);
                const columns = board.columns || {};
                if (Object.hasOwn(columns, id)) throw serviceError("La lista ya existe.", 409);
                const column = { name, color, position: sortByPosition(columns).length };
                board.columns = { ...columns, [id]: column };
                return { value: board, result: { id, ...column } };
            } });
    }
    await ensureInitialized();
    const name = normalizeName(payload?.name, "El nombre de la lista");
    const color = normalizeColor(payload?.color ?? "#9fc9ff");
    const columns = sortByPosition((await boardRef("columns").get()).val());
    const id = randomUUID();
    const column = { name, color, position: columns.length };
    await boardRef(`columns/${id}`).set(column);
    return { id, ...column };
}

async function updateColumn(id, payload, actor) {
    if (isTaskBoardCatalogAuditEnabled()) return transactTaskBoardCatalog({
        targetId: id, actorId: actor?.id, action: "task_board.column.updated",
        change: (board) => {
            if (!Object.hasOwn(board.columns || {}, id)) return null;
            const changes = {};
            if (Object.hasOwn(payload || {}, "name")) changes.name = normalizeName(payload.name, "El nombre de la lista");
            if (Object.hasOwn(payload || {}, "color")) changes.color = normalizeColor(payload.color);
            if (!Object.keys(changes).length) throw serviceError("No hay cambios para guardar.");
            const column = { ...board.columns[id], ...changes };
            board.columns[id] = column;
            return { value: board, result: { id, ...column } };
        }
    });
    const ref = boardRef(`columns/${id}`);
    const snapshot = await ref.get();
    if (!snapshot.exists()) return null;
    const changes = {};
    if (Object.hasOwn(payload || {}, "name")) changes.name = normalizeName(payload.name, "El nombre de la lista");
    if (Object.hasOwn(payload || {}, "color")) changes.color = normalizeColor(payload.color);
    if (!Object.keys(changes).length) throw serviceError("No hay cambios para guardar.");
    await ref.update(changes);
    return { id, ...snapshot.val(), ...changes };
}

async function reorderColumns(ids, actor) {
    if (isTaskBoardCatalogAuditEnabled()) return transactTaskBoardCatalog({
        targetId: "taskBoard", actorId: actor?.id, action: "task_board.column.reordered",
        change: (board) => {
            const columns = sortByPosition(board.columns);
            if (!Array.isArray(ids) || ids.length !== columns.length ||
                new Set(ids).size !== columns.length || ids.some((id) => !columns.some((column) => column.id === id))) {
                throw serviceError("El nuevo orden de listas no es válido.");
            }
            if (!ids.length) return { unchanged: true, result: [] };
            ids.forEach((id, position) => { board.columns[id].position = position; });
            return { value: board, result: sortByPosition(board.columns) };
        }
    });
    const columns = sortByPosition((await boardRef("columns").get()).val());
    if (!Array.isArray(ids) || ids.length !== columns.length ||
        new Set(ids).size !== columns.length || ids.some((id) => !columns.some((column) => column.id === id))) {
        throw serviceError("El nuevo orden de listas no es válido.");
    }
    const updates = {};
    ids.forEach((id, position) => updates[`columns/${id}/position`] = position);
    await boardRef().update(updates);
    return sortByPosition((await boardRef("columns").get()).val());
}

async function deleteColumn(id, actor) {
    if (isTaskBoardCatalogAuditEnabled()) return Boolean(await transactTaskBoardCatalog({
        targetId: id, actorId: actor?.id, action: "task_board.column.deleted",
        change: (board) => {
            if (!Object.hasOwn(board.columns || {}, id)) return null;
            if (Object.values(board.tasks || {}).some((task) => task?.columnId === id)) {
                throw serviceError("Esta lista contiene tareas. Muévelas o elimínalas antes de borrar la lista.", 409);
            }
            delete board.columns[id];
            sortByPosition(board.columns).forEach((item, position) => { board.columns[item.id].position = position; });
            return { value: board, result: true };
        }
    }));
    const [column, tasks] = await Promise.all([
        boardRef(`columns/${id}`).get(),
        boardRef("tasks").get()
    ]);
    if (!column.exists()) return false;
    if (Object.values(tasks.val() || {}).some((task) => task?.columnId === id)) {
        throw serviceError("Esta lista contiene tareas. Muévelas o elimínalas antes de borrar la lista.", 409);
    }
    await boardRef(`columns/${id}`).remove();
    const remaining = sortByPosition((await boardRef("columns").get()).val());
    const updates = {};
    remaining.forEach((item, position) => updates[`columns/${item.id}/position`] = position);
    if (Object.keys(updates).length) await boardRef().update(updates);
    return true;
}

async function createTask(payload, actor) {
    const task = validateTaskPayload(payload);
    if (isTaskBoardTaskAuditEnabled()) {
        const id = randomUUID();
        const historyId = randomUUID();
        const now = new Date().toISOString();
        return transactTaskBoardTask({ targetId: id, actorId: actor?.id, action: "task_board.task.created",
            change: (board, root) => {
                validateTaskReferences(board, root, task);
                const tasks = board.tasks || {};
                if (Object.hasOwn(tasks, id)) throw serviceError("La tarea ya existe.", 409);
                const data = {
                    ...task, position: Object.values(tasks).filter((value) => value?.columnId === task.columnId).length,
                    createdAt: now, updatedAt: now, comments: {}, attachments: {},
                    history: { [historyId]: taskHistory(actor, `Tarea creada por ${actor.firstName} ${actor.lastName}`.trim(), now) }
                };
                board.tasks = { ...tasks, [id]: data };
                return { value: board, result: normalizeTask(id, data) };
            } });
    }
    await Promise.all([
        assertColumnExists(task.columnId),
        assertLabelsExist(task.labelIds),
        assertAssigneeExists(task.assigneeId)
    ]);
    const tasks = (await boardRef("tasks").get()).val() || {};
    const position = Object.values(tasks).filter((value) => value?.columnId === task.columnId).length;
    const id = randomUUID();
    const now = new Date().toISOString();
    const historyId = randomUUID();
    const data = {
        ...task,
        position,
        createdAt: now,
        updatedAt: now,
        comments: {},
        attachments: {},
        history: {
            [historyId]: {
                text: `Tarea creada por ${actor.firstName} ${actor.lastName}`.trim(),
                actorId: actor.id,
                actorName: `${actor.firstName} ${actor.lastName}`.trim(),
                createdAt: now
            }
        }
    };
    await boardRef(`tasks/${id}`).set(data);
    return normalizeTask(id, data);
}

async function updateTask(id, payload, actor) {
    if (isTaskBoardTaskAuditEnabled()) {
        const now = new Date().toISOString();
        const historyId = randomUUID();
        return transactTaskBoardTask({ targetId: id, actorId: actor?.id, action: "task_board.task.updated",
            change: (board, root) => {
                const tasks = board.tasks || {};
                if (!Object.hasOwn(tasks, id)) return null;
                const existing = normalizeTask(id, tasks[id]);
                const changes = validateTaskPayload(payload, { partial: true });
                validateTaskReferences(board, root, changes);
                const updated = { ...tasks[id], ...changes, updatedAt: now };
                const diffs = Object.entries(changes)
                    .filter(([key, value]) => JSON.stringify(existing[key]) !== JSON.stringify(value))
                    .map(([key]) => key);
                if (diffs.length) updated.history = {
                    ...(updated.history || {}),
                    [historyId]: taskHistory(actor, `${actor.firstName} ${actor.lastName} actualizó ${diffs.join(", ")}`.trim(), now)
                };
                if (changes.columnId && changes.columnId !== existing.columnId) {
                    const source = tasksInColumn(tasks, existing.columnId, id);
                    const target = tasksInColumn(tasks, changes.columnId, id);
                    target.push([id, updated]);
                    source.forEach(([, value], position) => { value.position = position; });
                    target.forEach(([, value], position) => { value.position = position; });
                }
                tasks[id] = updated;
                return { value: board, result: normalizeTask(id, updated) };
            } });
    }
    const ref = boardRef(`tasks/${id}`);
    const snapshot = await ref.get();
    if (!snapshot.exists()) return null;
    const existing = normalizeTask(id, snapshot.val());
    const changes = validateTaskPayload(payload, { partial: true });
    await Promise.all([
        changes.columnId ? assertColumnExists(changes.columnId) : Promise.resolve(),
        changes.labelIds ? assertLabelsExist(changes.labelIds) : Promise.resolve(),
        changes.assigneeId !== undefined ? assertAssigneeExists(changes.assigneeId) : Promise.resolve()
    ]);
    const updated = { ...snapshot.val(), ...changes, updatedAt: new Date().toISOString() };
    const movingColumn = changes.columnId && changes.columnId !== existing.columnId;
    const diffs = Object.entries(changes)
        .filter(([key, value]) => JSON.stringify(existing[key]) !== JSON.stringify(value))
        .map(([key]) => key);
    if (diffs.length) {
        const historyId = randomUUID();
        updated.history = {
            ...(snapshot.val().history || {}),
            [historyId]: {
                text: `${actor.firstName} ${actor.lastName} actualizó ${diffs.join(", ")}`.trim(),
                actorId: actor.id,
                actorName: `${actor.firstName} ${actor.lastName}`.trim(),
                createdAt: updated.updatedAt
            }
        };
    }
    if (movingColumn) {
        const tasks = Object.entries((await boardRef("tasks").get()).val() || {});
        const sortTasks = (items) => items.sort((left, right) =>
            Number(left[1].position || 0) - Number(right[1].position || 0)
        );
        const source = sortTasks(tasks.filter(([taskId, task]) =>
            taskId !== id && task?.columnId === existing.columnId
        ));
        const target = sortTasks(tasks.filter(([taskId, task]) =>
            taskId !== id && task?.columnId === changes.columnId
        ));
        target.push([id, updated]);
        const updates = { [`tasks/${id}`]: updated };
        target.forEach(([taskId], position) => {
            if (taskId === id) {
                updated.position = position;
                updates[`tasks/${id}`] = updated;
            } else {
                updates[`tasks/${taskId}/position`] = position;
            }
        });
        source.forEach(([taskId], position) => {
            updates[`tasks/${taskId}/position`] = position;
        });
        await boardRef().update(updates);
    } else {
        await ref.set(updated);
    }
    return normalizeTask(id, updated);
}

async function moveTask(id, columnId, position, actor) {
    if (isTaskBoardTaskAuditEnabled()) {
        const now = new Date().toISOString();
        const historyId = randomUUID();
        return transactTaskBoardTask({ targetId: id, actorId: actor?.id, action: "task_board.task.moved",
            change: (board, root) => {
                const tasks = board.tasks || {};
                if (!Object.hasOwn(tasks, id)) return null;
                validateTaskReferences(board, root, { columnId });
                if (!columnId || typeof columnId !== "string" || !Object.hasOwn(board.columns || {}, columnId)) {
                    throw serviceError("La lista seleccionada no existe.", 404);
                }
                if (!Number.isInteger(position) || position < 0) throw serviceError("La posición de la tarea no es válida.");
                const task = tasks[id];
                const source = tasksInColumn(tasks, task.columnId, id);
                const target = task.columnId === columnId ? source : tasksInColumn(tasks, columnId, id);
                target.splice(Math.min(position, target.length), 0, [id, task]);
                if (task.columnId !== columnId) source.forEach(([, value], index) => { value.position = index; });
                target.forEach(([, value], index) => { value.columnId = columnId; value.position = index; });
                task.updatedAt = now;
                task.history = { ...(task.history || {}),
                    [historyId]: taskHistory(actor, `${actor.firstName} ${actor.lastName} movió la tarea a otra lista`.trim(), now) };
                return { value: board, result: normalizeTask(id, task) };
            } });
    }
    const task = await getTask(id);
    if (!task) return null;
    await assertColumnExists(columnId);
    if (!Number.isInteger(position) || position < 0) throw serviceError("La posición de la tarea no es válida.");

    const allTasks = (await boardRef("tasks").get()).val() || {};
    const source = Object.entries(allTasks)
        .filter(([taskId, item]) => taskId !== id && item?.columnId === task.columnId)
        .sort((left, right) => Number(left[1].position || 0) - Number(right[1].position || 0));
    const target = task.columnId === columnId
        ? source
        : Object.entries(allTasks)
            .filter(([taskId, item]) => taskId !== id && item?.columnId === columnId)
            .sort((left, right) => Number(left[1].position || 0) - Number(right[1].position || 0));
    target.splice(Math.min(position, target.length), 0, [id, { ...allTasks[id], columnId }]);
    const updates = {};
    target.forEach(([taskId, value], index) => {
        updates[`tasks/${taskId}/columnId`] = columnId;
        updates[`tasks/${taskId}/position`] = index;
    });
    if (task.columnId !== columnId) {
        source.forEach(([taskId], index) => {
            updates[`tasks/${taskId}/position`] = index;
        });
    }
    const now = new Date().toISOString();
    updates[`tasks/${id}/updatedAt`] = now;
    updates[`tasks/${id}/history/${randomUUID()}`] = {
        text: `${actor.firstName} ${actor.lastName} movió la tarea a otra lista`.trim(),
        actorId: actor.id,
        actorName: `${actor.firstName} ${actor.lastName}`.trim(),
        createdAt: now
    };
    await boardRef().update(updates);
    return getTask(id);
}

async function deleteTask(id, actor) {
    if (isTaskBoardTaskAuditEnabled()) {
        const now = new Date().toISOString();
        return Boolean(await transactTaskBoardTask({
            targetId: id, actorId: actor?.id, action: "task_board.task.deleted",
            change: (board, root) => {
                if (!Object.hasOwn(board.tasks || {}, id)) return null;
                for (const [attachmentId, attachment] of Object.entries(board.tasks[id].attachments || {})) {
                    retainTaskAttachment(root, id, attachmentId, attachment, now);
                }
                delete board.tasks[id];
                return { value: board, result: true };
            }
        }));
    }
    const task = await getTask(id);
    if (!task) return false;
    await Promise.all(task.attachments.map((attachment) => deleteTaskAttachment(attachment.path)));
    await boardRef(`tasks/${id}`).remove();
    return true;
}

async function createLabel(payload, actor) {
    const name = normalizeName(payload?.name, "El nombre de la etiqueta");
    const color = normalizeColor(payload?.color);
    if (isTaskBoardCatalogAuditEnabled()) {
        const id = randomUUID();
        return transactTaskBoardCatalog({ targetId: id, actorId: actor?.id, action: "task_board.label.created",
            change: (board) => {
                const labels = board.labels || {};
                if (Object.values(labels).some((label) => label?.name?.toLowerCase() === name.toLowerCase())) {
                    throw serviceError("Ya existe una etiqueta con ese nombre.", 409);
                }
                if (Object.hasOwn(labels, id)) throw serviceError("La etiqueta ya existe.", 409);
                const label = { name, color };
                board.labels = { ...labels, [id]: label };
                return { value: board, result: { id, ...label } };
            } });
    }
    const labels = (await boardRef("labels").get()).val() || {};
    if (Object.values(labels).some((label) => label?.name?.toLowerCase() === name.toLowerCase())) {
        throw serviceError("Ya existe una etiqueta con ese nombre.", 409);
    }
    const id = randomUUID();
    const label = { name, color };
    await boardRef(`labels/${id}`).set(label);
    return { id, ...label };
}

async function updateLabel(id, payload, actor) {
    if (isTaskBoardCatalogAuditEnabled()) return transactTaskBoardCatalog({
        targetId: id, actorId: actor?.id, action: "task_board.label.updated",
        change: (board) => {
            const labels = board.labels || {};
            if (!Object.hasOwn(labels, id)) return null;
            const changes = {};
            if (Object.hasOwn(payload || {}, "name")) changes.name = normalizeName(payload.name, "El nombre de la etiqueta");
            if (Object.hasOwn(payload || {}, "color")) changes.color = normalizeColor(payload.color);
            if (!Object.keys(changes).length) throw serviceError("No hay cambios para guardar.");
            if (changes.name && Object.entries(labels).some(([labelId, label]) =>
                labelId !== id && label?.name?.toLowerCase() === changes.name.toLowerCase()
            )) throw serviceError("Ya existe una etiqueta con ese nombre.", 409);
            const label = { ...labels[id], ...changes };
            board.labels[id] = label;
            return { value: board, result: { id, ...label } };
        }
    });
    const ref = boardRef(`labels/${id}`);
    const snapshot = await ref.get();
    if (!snapshot.exists()) return null;
    const changes = {};
    if (Object.hasOwn(payload || {}, "name")) changes.name = normalizeName(payload.name, "El nombre de la etiqueta");
    if (Object.hasOwn(payload || {}, "color")) changes.color = normalizeColor(payload.color);
    if (!Object.keys(changes).length) throw serviceError("No hay cambios para guardar.");
    const labels = (await boardRef("labels").get()).val() || {};
    if (changes.name && Object.entries(labels).some(([labelId, label]) =>
        labelId !== id && label?.name?.toLowerCase() === changes.name.toLowerCase()
    )) throw serviceError("Ya existe una etiqueta con ese nombre.", 409);
    await ref.update(changes);
    return { id, ...snapshot.val(), ...changes };
}

async function deleteLabel(id, actor) {
    if (isTaskBoardCatalogAuditEnabled()) return Boolean(await transactTaskBoardCatalog({
        targetId: id, actorId: actor?.id, action: "task_board.label.deleted",
        change: (board) => {
            if (!Object.hasOwn(board.labels || {}, id)) return null;
            delete board.labels[id];
            for (const task of Object.values(board.tasks || {})) {
                if (task?.labelIds?.includes(id)) task.labelIds = task.labelIds.filter((labelId) => labelId !== id);
            }
            return { value: board, result: true };
        }
    }));
    const labelRef = boardRef(`labels/${id}`);
    if (!(await labelRef.get()).exists()) return false;
    const tasks = (await boardRef("tasks").get()).val() || {};
    const updates = { [`labels/${id}`]: null };
    for (const [taskId, task] of Object.entries(tasks)) {
        if (task?.labelIds?.includes(id)) {
            updates[`tasks/${taskId}/labelIds`] = task.labelIds.filter((labelId) => labelId !== id);
        }
    }
    await boardRef().update(updates);
    return true;
}

async function addComment(taskId, text, actor) {
    if (isTaskBoardTaskAuditEnabled()) {
        if (typeof taskId !== "string" || !/^[A-Za-z0-9_-]+$/.test(taskId)) {
            throw serviceError("El identificador del comentario no es válido.");
        }
        const commentId = boardRef(`tasks/${taskId}/comments`).push().key;
        const historyId = randomUUID();
        const now = new Date().toISOString();
        return transactTaskBoardTask({ targetId: commentId, taskId, actorId: actor?.id, action: "task_board.comment.created",
            change: (board) => {
                if (!Object.hasOwn(board.tasks || {}, taskId)) return null;
                const task = board.tasks[taskId];
                const comment = { text: normalizeName(text, "El comentario"), authorId: actor.id,
                    authorName: `${actor.firstName} ${actor.lastName}`.trim(), createdAt: now };
                task.comments = { ...(task.comments || {}), [commentId]: comment };
                task.updatedAt = now;
                task.history = { ...(task.history || {}),
                    [historyId]: taskHistory(actor, `${actor.firstName} ${actor.lastName} añadió un comentario`.trim(), now) };
                return { value: board, result: { id: commentId, ...comment } };
            } });
    }
    const ref = boardRef(`tasks/${taskId}`);
    if (!(await ref.get()).exists()) return null;
    const comment = {
        text: normalizeName(text, "El comentario"),
        authorId: actor.id,
        authorName: `${actor.firstName} ${actor.lastName}`.trim(),
        createdAt: new Date().toISOString()
    };
    const commentRef = ref.child("comments").push();
    const updates = {
        [`comments/${commentRef.key}`]: comment,
        updatedAt: comment.createdAt,
        [`history/${randomUUID()}`]: {
            text: `${actor.firstName} ${actor.lastName} añadió un comentario`.trim(),
            actorId: actor.id,
            actorName: `${actor.firstName} ${actor.lastName}`.trim(),
            createdAt: comment.createdAt
        }
    };
    await ref.update(updates);
    return { id: commentRef.key, ...comment };
}

async function updateComment(taskId, commentId, text, actor) {
    if (![taskId, commentId].every((id) => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id))) {
        throw serviceError("El identificador del comentario no es válido.");
    }
    if (isTaskBoardTaskAuditEnabled()) {
        const updatedAt = new Date().toISOString();
        const historyId = randomUUID();
        return transactTaskBoardTask({ targetId: commentId, taskId, actorId: actor?.id, action: "task_board.comment.updated",
            change: (board) => {
                if (!Object.hasOwn(board.tasks || {}, taskId)) return null;
                const task = board.tasks[taskId];
                if (!Object.hasOwn(task.comments || {}, commentId)) throw serviceError("El comentario no existe.", 404);
                const comment = task.comments[commentId];
                if (comment.authorId !== actor.id) throw serviceError("Solo el autor puede editar este comentario.", 403);
                const updated = { ...comment, text: normalizeName(text, "El comentario"), updatedAt };
                task.comments[commentId] = updated;
                task.updatedAt = updatedAt;
                task.history = { ...(task.history || {}),
                    [historyId]: taskHistory(actor, `${actor.firstName} ${actor.lastName} modificó un comentario`.trim(), updatedAt) };
                return { value: board, result: { id: commentId, ...updated } };
            } });
    }
    const taskRef = boardRef(`tasks/${taskId}`);
    const taskSnapshot = await taskRef.get();
    if (!taskSnapshot.exists()) return null;
    const commentSnapshot = await taskRef.child(`comments/${commentId}`).get();
    if (!commentSnapshot.exists()) throw serviceError("El comentario no existe.", 404);
    const comment = commentSnapshot.val();
    if (comment.authorId !== actor.id) {
        throw serviceError("Solo el autor puede editar este comentario.", 403);
    }
    const updatedAt = new Date().toISOString();
    const updatedComment = { ...comment, text: normalizeName(text, "El comentario"), updatedAt };
    await taskRef.update({
        [`comments/${commentId}`]: updatedComment,
        updatedAt,
        [`history/${randomUUID()}`]: {
            text: `${actor.firstName} ${actor.lastName} modificó un comentario`.trim(),
            actorId: actor.id,
            actorName: `${actor.firstName} ${actor.lastName}`.trim(),
            createdAt: updatedAt
        }
    });
    return { id: commentId, ...updatedComment };
}

async function removeComment(taskId, commentId, actor) {
    if (![taskId, commentId].every((id) => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id))) {
        throw serviceError("El identificador del comentario no es válido.");
    }
    if (isTaskBoardTaskAuditEnabled()) {
        const deletedAt = new Date().toISOString();
        const historyId = randomUUID();
        return Boolean(await transactTaskBoardTask({
            targetId: commentId, taskId, actorId: actor?.id, action: "task_board.comment.deleted",
            change: (board) => {
                if (!Object.hasOwn(board.tasks || {}, taskId)) return null;
                const task = board.tasks[taskId];
                if (!Object.hasOwn(task.comments || {}, commentId)) return null;
                if (task.comments[commentId].authorId !== actor.id && !actor.permissions?.includes("users:manage")) {
                    throw serviceError("No tienes permiso para eliminar este comentario.", 403);
                }
                delete task.comments[commentId];
                task.updatedAt = deletedAt;
                task.history = { ...(task.history || {}),
                    [historyId]: taskHistory(actor, `${actor.firstName} ${actor.lastName} eliminó un comentario`.trim(), deletedAt) };
                return { value: board, result: true };
            }
        }));
    }
    const taskRef = boardRef(`tasks/${taskId}`);
    const taskSnapshot = await taskRef.get();
    if (!taskSnapshot.exists()) return false;
    const commentSnapshot = await taskRef.child(`comments/${commentId}`).get();
    if (!commentSnapshot.exists()) return false;
    const comment = commentSnapshot.val();
    if (comment.authorId !== actor.id && !actor.permissions?.includes("users:manage")) {
        throw serviceError("No tienes permiso para eliminar este comentario.", 403);
    }
    const deletedAt = new Date().toISOString();
    await taskRef.update({
        [`comments/${commentId}`]: null,
        updatedAt: deletedAt,
        [`history/${randomUUID()}`]: {
            text: `${actor.firstName} ${actor.lastName} eliminó un comentario`.trim(),
            actorId: actor.id,
            actorName: `${actor.firstName} ${actor.lastName}`.trim(),
            createdAt: deletedAt
        }
    });
    return true;
}

async function addAttachment(taskId, file, actor) {
    if (isTaskBoardTaskAuditEnabled() && (typeof taskId !== "string" || !/^[A-Za-z0-9_-]+$/.test(taskId))) {
        throw serviceError("El identificador de la tarea no es válido.");
    }
    if (isTaskBoardTaskAuditEnabled() && (typeof actor?.id !== "string" || !actor.id)) {
        throw serviceError("La identidad del actor no es válida.", 401);
    }
    const taskRef = boardRef(`tasks/${taskId}`);
    if (!(await taskRef.get()).exists()) return null;
    const attachment = await uploadTaskAttachment(taskId, file, actor);
    if (isTaskBoardTaskAuditEnabled()) {
        try {
            const result = await transactTaskBoardTask({
                targetId: attachment.id, taskId, actorId: actor?.id, action: "task_board.attachment.created",
                change: (board) => {
                    if (!Object.hasOwn(board.tasks || {}, taskId)) return null;
                    const task = board.tasks[taskId];
                    task.attachments = task.attachments || {};
                    if (Object.hasOwn(task.attachments, attachment.id)) throw serviceError("El archivo adjunto ya existe.", 409);
                    task.attachments[attachment.id] = attachment;
                    return { value: board, result: attachment };
                }
            });
            if (!result) console.warn("Archivo de tablero conservado tras desaparecer la tarea:", attachment.id);
            return result;
        } catch (error) {
            console.error("No se pudo confirmar el adjunto auditado; el archivo se conserva para revisión:", attachment.id, error);
            throw error;
        }
    }
    try {
        const attachmentRef = taskRef.child("attachments").child(attachment.id);
        await attachmentRef.set(attachment);
        return attachment;
    } catch (error) {
        await deleteTaskAttachment(attachment.path);
        throw error;
    }
}

async function removeAttachment(taskId, attachmentId, actor) {
    if (isTaskBoardTaskAuditEnabled()) {
        if (![taskId, attachmentId].every((id) => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id))) {
            throw serviceError("El identificador del archivo adjunto no es válido.");
        }
        const now = new Date().toISOString();
        return Boolean(await transactTaskBoardTask({
            targetId: attachmentId, taskId, actorId: actor?.id, action: "task_board.attachment.deleted",
            change: (board, root) => {
                if (!Object.hasOwn(board.tasks || {}, taskId)) return null;
                const task = board.tasks[taskId];
                if (!Object.hasOwn(task.attachments || {}, attachmentId)) return null;
                retainTaskAttachment(root, taskId, attachmentId, task.attachments[attachmentId], now);
                delete task.attachments[attachmentId];
                return { value: board, result: true };
            }
        }));
    }
    const ref = boardRef(`tasks/${taskId}/attachments/${attachmentId}`);
    const snapshot = await ref.get();
    if (!snapshot.exists()) return false;
    await deleteTaskAttachment(snapshot.val().path);
    await ref.remove();
    return true;
}

module.exports = {
    MAX_ATTACHMENT_SIZE: 15 * 1024 * 1024,
    addAttachment,
    addComment,
    createColumn,
    createLabel,
    createTask,
    deleteColumn,
    deleteLabel,
    deleteTask,
    getBoard,
    moveTask,
    removeComment,
    removeAttachment,
    reorderColumns,
    updateColumn,
    updateComment,
    updateLabel,
    updateTask
};
