// Runs before the app so the first paint already has the right theme (no flash of light mode).
// A theme the page's host already set (an embedding viewer) wins until the person picks one here.
(function () {
  var root = document.documentElement;
  var system = function () {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  };
  try {
    var t = localStorage.getItem("atp.theme");
    var host = root.dataset.theme;
    if (t || (host !== "dark" && host !== "light")) {
      t = t || "system";
      root.dataset.theme = t === "system" ? system() : t === "dark" ? "dark" : "light";
    }
    if (localStorage.getItem("atp.motion") === "reduced") root.dataset.motion = "reduced";
  } catch (e) {
    if (root.dataset.theme !== "dark" && root.dataset.theme !== "light") root.dataset.theme = system();
  }
})();
