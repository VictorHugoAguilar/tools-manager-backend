const FIELDS = {
    shelves: ["name", "description", "position"],
    levels: ["name", "shelfId", "position", "width", "depth"],
    organizers: ["name", "levelId", "type", "position", "columns", "width", "depth", "description"],
    compartments: ["name", "organizerId", "position", "row", "column", "size"],
    materials: ["name", "compartmentId", "category", "reference", "diameter", "length",
        "innerDiameter", "outerDiameter", "material", "headType", "threadType", "quantity", "notes"]
};
const MAX_VALUE_LENGTH = 2048;

function snapshot(collection, entity) {
    if (!entity) return null;
    const result = {};
    for (const field of FIELDS[collection]) {
        const value = entity[field];
        if (typeof value === "string") {
            result[field] = value.length > MAX_VALUE_LENGTH ? `${value.slice(0, MAX_VALUE_LENGTH)}…` : value;
        } else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) || value === null) {
            result[field] = value;
        }
    }
    if (collection === "materials") result.hasImage = Boolean(entity.imagePath || entity.imageUrl);
    return result;
}

function workshopDetails(collection, before, after) {
    const previous = snapshot(collection, before);
    const next = snapshot(collection, after);
    if (previous && next) {
        for (const field of new Set([...Object.keys(previous), ...Object.keys(next)])) {
            const unchanged = field === "hasImage"
                ? previous[field] === next[field] : before[field] === after[field];
            if (unchanged) {
                delete previous[field];
                delete next[field];
            }
        }
    }
    return { changesBefore: JSON.stringify(previous), changesAfter: JSON.stringify(next) };
}

function auditEnvironment() {
    return ["production", "test"].includes(process.env.NODE_ENV) ? process.env.NODE_ENV : "development";
}

module.exports = { workshopDetails, auditEnvironment };
