(function () {
  var root = document.documentElement;
  var theme = "dark";
  var language = "zh-CN";
  try {
    var savedTheme = localStorage.getItem("theme");
    if (savedTheme === "light" || savedTheme === "dark") theme = savedTheme;
    var savedLanguage = localStorage.getItem("language");
    if (savedLanguage === "en" || savedLanguage === "zh-CN") {
      language = savedLanguage;
    } else if (!navigator.language.toLowerCase().startsWith("zh")) {
      language = "en";
    }
  } catch (error) {
    console.warn("Unable to read display preferences", error);
  }
  root.dataset.theme = theme;
  root.dataset.language = language;
  root.lang = language;
  root.style.colorScheme = theme;
})();
