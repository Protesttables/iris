// Iris.exe: starts Iris (iris.py next to this exe) with pythonw, no console window.
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <wchar.h>
#include <stdio.h>

static wchar_t dir[MAX_PATH], logpath[MAX_PATH];

static void log_line(const wchar_t *msg) {
    FILE *f = _wfopen(logpath, L"a, ccs=UTF-8");
    if (!f) return;
    SYSTEMTIME t; GetLocalTime(&t);
    fwprintf(f, L"[%04d-%02d-%02d %02d:%02d:%02d] Iris.exe: %ls\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, msg);
    fclose(f);
}

static BOOL exists(const wchar_t *p) {
    DWORD a = GetFileAttributesW(p);
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

// Newest %LOCALAPPDATA%\Python\pythoncore-*\pythonw.exe (Python install manager layout).
static BOOL newest_pythoncore(const wchar_t *local, wchar_t *out) {
    wchar_t pattern[MAX_PATH], best[MAX_PATH] = L"";
    swprintf(pattern, MAX_PATH, L"%ls\\Python\\pythoncore-*", local);
    WIN32_FIND_DATAW fd; HANDLE h = FindFirstFileW(pattern, &fd);
    if (h == INVALID_HANDLE_VALUE) return FALSE;
    do {
        if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && wcscmp(fd.cFileName, best) > 0) {
            wchar_t cand[MAX_PATH];
            swprintf(cand, MAX_PATH, L"%ls\\Python\\%ls\\pythonw.exe", local, fd.cFileName);
            if (exists(cand)) wcscpy(best, fd.cFileName);
        }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    if (!best[0]) return FALSE;
    swprintf(out, MAX_PATH, L"%ls\\Python\\%ls\\pythonw.exe", local, best);
    return TRUE;
}

static BOOL find_pythonw(wchar_t *out) {
    wchar_t local[MAX_PATH] = L"";
    GetEnvironmentVariableW(L"LOCALAPPDATA", local, MAX_PATH);
    if (local[0]) {
        swprintf(out, MAX_PATH, L"%ls\\Python\\bin\\pythonw.exe", local);
        if (exists(out)) return TRUE;
        if (newest_pythoncore(local, out)) return TRUE;
    }
    if (SearchPathW(NULL, L"pythonw.exe", NULL, MAX_PATH, out, NULL)) return TRUE;
    if (SearchPathW(NULL, L"pyw.exe", NULL, MAX_PATH, out, NULL)) return TRUE;
    return FALSE;
}

int WINAPI wWinMain(HINSTANCE hi, HINSTANCE hp, PWSTR cmd, int show) {
    GetModuleFileNameW(NULL, dir, MAX_PATH);
    wchar_t *slash = wcsrchr(dir, L'\\'); if (slash) *slash = 0;
    swprintf(logpath, MAX_PATH, L"%ls\\iris-launch.log", dir);

    wchar_t script[MAX_PATH], py[MAX_PATH], line[3 * MAX_PATH], msg[4 * MAX_PATH];
    swprintf(script, MAX_PATH, L"%ls\\iris.py", dir);
    if (!exists(script)) {
        swprintf(msg, 4 * MAX_PATH, L"Iris could not find iris.py next to Iris.exe:\n%ls", script);
        log_line(msg); MessageBoxW(NULL, msg, L"Iris", MB_ICONERROR); return 1;
    }
    if (!find_pythonw(py)) {
        wcscpy(msg, L"Iris could not find Python (pythonw.exe). Install Python or add it to PATH.");
        log_line(msg); MessageBoxW(NULL, msg, L"Iris", MB_ICONERROR); return 1;
    }
    swprintf(line, 3 * MAX_PATH, L"\"%ls\" \"%ls\"", py, script);
    STARTUPINFOW si = { sizeof(si) }; PROCESS_INFORMATION pi;
    if (!CreateProcessW(py, line, NULL, NULL, FALSE, 0, NULL, dir, &si, &pi)) {
        swprintf(msg, 4 * MAX_PATH, L"Iris could not start Python (error %lu):\n%ls", GetLastError(), py);
        log_line(msg); MessageBoxW(NULL, msg, L"Iris", MB_ICONERROR); return 1;
    }
    swprintf(msg, 4 * MAX_PATH, L"started %ls", py);
    log_line(msg);
    CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    return 0;
}
