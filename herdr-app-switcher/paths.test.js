import { describe, expect, test } from "bun:test";
import { baseOf, expandHome, expandSearchDir, normalizeFolder, parentOf, parentPath, relativeTo, outermostRepos, shortenHome, spaceForRepo } from "./paths.js";

describe("expandHome", () => {
  test("expands ~ and ~/…", () => {
    expect(expandHome("~", "/Users/me")).toBe("/Users/me");
    expect(expandHome("~/git", "/Users/me")).toBe("/Users/me/git");
  });
  test("leaves other paths alone", () => {
    expect(expandHome("/srv/code", "/Users/me")).toBe("/srv/code");
    expect(expandHome("rel/path", "/Users/me")).toBe("rel/path");
  });
});

describe("normalizeFolder", () => {
  const homes = new Map([[null, "/Users/me"], ["vps", "/root"]]);

  test("empty means that machine's home", () => {
    expect(normalizeFolder("", null, homes)).toBe("/Users/me");
    expect(normalizeFolder("", "vps", homes)).toBe("/root");
    expect(normalizeFolder(null, null, homes)).toBe("/Users/me");
  });

  test("expands ~ and drops trailing slashes", () => {
    expect(normalizeFolder("~/git/app/", null, homes)).toBe("/Users/me/git/app");
    expect(normalizeFolder("/root/code/", "vps", homes)).toBe("/root/code");
  });

  test("keeps paths it has no home for", () => {
    expect(normalizeFolder("/srv/app/", "vps", new Map())).toBe("/srv/app/".replace(/\/$/, ""));
    expect(normalizeFolder("", "ghost", new Map())).toBe("");
  });
});

describe("expandSearchDir", () => {
  const machines = ["vps", "mini"];
  const only = (entry, known = machines) => expandSearchDir(entry, known).entries;

  test("a bare path is this machine", () => {
    expect(only("~/git")).toEqual([{ machine: null, path: "~/git", label: "~/git" }]);
  });

  test("a Windows drive and a colon in a home path are not machines", () => {
    expect(only("C:/code")).toEqual([{ machine: null, path: "C:/code", label: "C:/code" }]);
    expect(only("~/a:b")).toEqual([{ machine: null, path: "~/a:b", label: "~/a:b" }]);
  });

  test("machine:path is one entry", () => {
    expect(only("vps:~/code")).toEqual([{ machine: "vps", path: "~/code", label: "vps:~/code" }]);
  });

  test("the object form says the same thing", () => {
    expect(only({ machine: "vps", path: "~/code" })).toEqual(only("vps:~/code"));
    expect(only({ machine: null, path: "~/code" })).toEqual(only("~/code"));
  });

  test("* is this machine and every connected one", () => {
    const every = [
      { machine: null, path: "~/git", label: "~/git" },
      { machine: "vps", path: "~/git", label: "vps:~/git" },
      { machine: "mini", path: "~/git", label: "mini:~/git" },
    ];
    expect(only("*:~/git")).toEqual(every);
    expect(only({ machine: "*", path: "~/git" })).toEqual(every);
  });

  test("* with nothing else connected is this machine, and says so", () => {
    const { entries, problems } = expandSearchDir("*:~/git", []);
    expect(entries).toEqual([{ machine: null, path: "~/git", label: "~/git" }]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("no other machines");
  });

  test("an unknown machine is a problem, not an entry", () => {
    const { entries, problems } = expandSearchDir("ghost:~/git", machines);
    expect(entries).toEqual([]);
    expect(problems[0]).toContain('no connected machine named "ghost"');
  });

  test("a machine with no path is skipped", () => {
    expect(expandSearchDir("vps:", machines).entries).toEqual([]);
    expect(expandSearchDir("*:", machines).problems[0]).toContain("no path");
  });
});

describe("spaceForRepo", () => {
  const homes = new Map([[null, "/Users/me"]]);
  const repo = { path: "/Users/me/git/app", machine: null };
  const space = (folder, machine = null) => ({ id: folder + machine, folder, machine });

  test("finds a space by absolute folder", () => {
    expect(spaceForRepo(repo, [space("/Users/me/git/app")], homes)).not.toBeNull();
  });

  test("finds a space whose folder is written with ~ or trailing slash", () => {
    expect(spaceForRepo(repo, [space("~/git/app/")], homes)).not.toBeNull();
  });

  test("ignores a space for the same path on another machine", () => {
    expect(spaceForRepo(repo, [space("/Users/me/git/app", "vps")], homes)).toBeNull();
  });

  test("ignores a different repo", () => {
    expect(spaceForRepo(repo, [space("/Users/me/git/other")], homes)).toBeNull();
  });

  test("a repo at home matches a space with an empty folder", () => {
    const atHome = { path: "/Users/me", machine: null };
    expect(spaceForRepo(atHome, [space("")], homes)).not.toBeNull();
  });
});

describe("path pieces", () => {
  test("parentOf", () => {
    expect(parentOf("joe-p/app")).toBe("joe-p");
    expect(parentOf("a/b/c")).toBe("a/b");
    expect(parentOf("app")).toBe("");
    expect(parentOf("")).toBe("");
  });

  test("baseOf", () => {
    expect(baseOf("/Users/me/git/app")).toBe("app");
    expect(baseOf("/Users/me/git/app/")).toBe("app");
    expect(baseOf("/")).toBe("/");
    expect(baseOf("app")).toBe("app");
  });

  test("relativeTo", () => {
    expect(relativeTo("/Users/me/git/app", "/Users/me/git")).toBe("app");
    expect(relativeTo("/Users/me/git", "/Users/me/git")).toBe("");
    expect(relativeTo("/Users/me/git/app", "/Users/me/git/")).toBe("app");
    expect(relativeTo("/elsewhere/app", "/Users/me/git")).toBe("/elsewhere/app");
  });

  test("shortenHome", () => {
    expect(shortenHome("/Users/me/git/app", "/Users/me")).toBe("~/git/app");
    expect(shortenHome("/Users/me", "/Users/me")).toBe("~");
    expect(shortenHome("/srv/app", "/Users/me")).toBe("/srv/app");
    expect(shortenHome("/srv/app", undefined)).toBe("/srv/app");
  });
});

describe("parentPath", () => {
  test("strips the last segment", () => {
    expect(parentPath("/a/b/c")).toBe("/a/b");
    expect(parentPath("/a")).toBe("/");
    expect(parentPath("/a/")).toBe("/");
  });
  test("has no parent for a bare name", () => {
    expect(parentPath("app")).toBe("");
    expect(parentPath("")).toBe("");
  });
  test("walks up a drive path until it runs out", () => {
    expect(parentPath("C:/code/app")).toBe("C:/code");
    expect(parentPath("C:/code")).toBe("C:");
    expect(parentPath("C:")).toBe("");
  });
});

describe("outermostRepos", () => {
  const repo = (path, machine = null) => ({ key: `${machine ?? ""}\u0000${path}`, path, machine });

  test("keeps unrelated repos", () => {
    const list = [repo("/g/a"), repo("/g/b")];
    expect(outermostRepos(list)).toBe(list);
  });

  test("drops a repo nested inside another", () => {
    const outer = repo("/g/app");
    const inner = repo("/g/app/vendor/lib");
    expect(outermostRepos([outer, inner])).toEqual([outer]);
  });

  test("drops a nested repo at any depth", () => {
    const outer = repo("/g/app");
    const deep = repo("/g/app/a/b/c");
    expect(outermostRepos([outer, deep])).toEqual([outer]);
  });

  test("the same path on another machine is not nested", () => {
    const local = repo("/g/app");
    const remote = repo("/g/app", "vps");
    expect(outermostRepos([local, remote])).toEqual([local, remote]);
  });

  test("a shared prefix that is not a repo path is not nesting", () => {
    const list = [repo("/g/app"), repo("/g/application")];
    expect(outermostRepos(list)).toEqual(list);
  });
});
