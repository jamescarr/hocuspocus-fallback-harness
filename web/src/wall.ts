// Three clients side by side, each in its own same-origin frame.
const CLIENTS = ["alice", "bob", "carol"];

const params = new URLSearchParams(location.search);
const wall = document.getElementById("wall");
if (!wall) {
	throw new Error("#wall is missing");
}

for (const client of CLIENTS) {
	const query = new URLSearchParams({ client });
	for (const name of ["room", "run"]) {
		const value = params.get(name);
		if (value) {
			query.set(name, value);
		}
	}

	const figure = document.createElement("figure");
	const caption = document.createElement("figcaption");
	caption.textContent = client;
	const frame = document.createElement("iframe");
	frame.title = client;
	frame.name = client;
	frame.src = `/?${query}`;
	figure.append(caption, frame);
	wall.append(figure);
}
