' Launches Iris Studio with no console window. This is what the Iris desktop shortcut runs.
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = appDir
shell.Run "pythonw.exe " & Chr(34) & appDir & "\iris.py" & Chr(34), 0, False
