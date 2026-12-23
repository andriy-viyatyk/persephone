setTimeout(() => require("node:fs").writeFileSync("late-marker.txt", "x"), 1000);
