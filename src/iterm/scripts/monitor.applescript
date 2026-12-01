-- Fixed monitor operations. Arguments are data; no client-provided AppleScript is evaluated.
on findWindow(windowIdentifier)
    tell application "iTerm2"
        repeat with windowIndex from 1 to (count windows)
            set candidate to window windowIndex
            if (id of candidate as text) is windowIdentifier then return candidate
        end repeat
    end tell
    return missing value
end findWindow

on findSession(targetWindow, sessionIdentifier)
    tell application "iTerm2"
        repeat with tabIndex from 1 to (count tabs of targetWindow)
            set terminalTab to tab tabIndex of targetWindow
            repeat with sessionIndex from 1 to (count sessions of terminalTab)
                set candidate to session sessionIndex of terminalTab
                if (id of candidate as text) is sessionIdentifier then return candidate
            end repeat
        end repeat
    end tell
    return missing value
end findSession

on sessionOwner(targetSession)
    tell application "iTerm2"
        tell targetSession
            try
                set marker to variable named "user.glm_monitor"
                if marker is missing value then return ""
                return marker as text
            on error
                return ""
            end try
        end tell
    end tell
end sessionOwner

on sessionResult(targetWindow, targetSession)
    -- The application's `tab` class shadows AppleScript's text constant inside tell.
    set fieldSeparator to ASCII character 9
    tell application "iTerm2"
        return (id of targetWindow as text) & fieldSeparator & (id of targetSession as text) & fieldSeparator & (columns of targetSession as text) & fieldSeparator & (rows of targetSession as text)
    end tell
end sessionResult

on run argv
    set fieldSeparator to ASCII character 9
    set rowSeparator to ASCII character 10
    set operation to item 1 of argv
    if operation is "open" then
        set ownerMarker to item 2 of argv
        set viewerCommand to item 3 of argv
        -- Sending create launches the application if necessary. Never reuse a user window.
        tell application "iTerm2"
            set managedWindow to (create window with default profile command viewerCommand)
            set managedTab to item 1 of tabs of managedWindow
            set managedSession to item 1 of sessions of managedTab
            tell managedSession
                set variable named "user.glm_monitor" to ownerMarker
                set name to "GLM agent monitor"
            end tell
        end tell
        return my sessionResult(managedWindow, managedSession)
    end if

    if application "iTerm2" is not running then return "missing"
    set windowIdentifier to item 2 of argv
    try
        set managedWindow to my findWindow(windowIdentifier)
    on error errorMessage number errorNumber
        if operation is "snapshot" and (errorNumber is -1719 or errorNumber is -1728) then return "changing"
        error errorMessage number errorNumber
    end try
    if managedWindow is missing value then return "missing"

    if operation is "snapshot" then
        set resultText to ""
        try
            tell application "iTerm2"
                repeat with terminalTab in tabs of managedWindow
                    repeat with terminalSession in sessions of terminalTab
                        set marker to my sessionOwner(terminalSession)
                        set resultText to resultText & (id of terminalSession as text) & fieldSeparator & marker & fieldSeparator & (columns of terminalSession as text) & fieldSeparator & (rows of terminalSession as text) & rowSeparator
                    end repeat
                end repeat
            end tell
        on error errorMessage number errorNumber
            -- Session lists can change while iTerm2 animates a close. Retry this read only.
            if errorNumber is -1719 or errorNumber is -1728 then return "changing"
            error errorMessage number errorNumber
        end try
        return resultText
    end if

    if operation is "close-window" then
        -- Validate every session before closing anything: manually added tabs/panes are protected.
        tell application "iTerm2"
            repeat with terminalTab in tabs of managedWindow
                repeat with terminalSession in sessions of terminalTab
                    set foundOwnership to false
                    set actualId to id of terminalSession as text
                    set actualOwner to my sessionOwner(terminalSession)
                    repeat with argumentIndex from 3 to (count argv) by 2
                        if actualId is (item argumentIndex of argv) and actualOwner is (item (argumentIndex + 1) of argv) then set foundOwnership to true
                    end repeat
                    if not foundOwnership then error "Unmanaged session; refusing window closure" number -2704
                end repeat
            end repeat
            close managedWindow
        end tell
        return "closed"
    end if

    set sessionIdentifier to item 3 of argv
    set expectedOwner to item 4 of argv
    set managedSession to my findSession(managedWindow, sessionIdentifier)
    if managedSession is missing value then return "missing"
    if my sessionOwner(managedSession) is not expectedOwner then error "Managed session ownership mismatch" number -2704

    if operation is "close-pane" then
        tell application "iTerm2" to close managedSession
        return "closed"
    else if operation is "split" then
        set newOwner to item 5 of argv
        set splitDirection to item 6 of argv
        set viewerCommand to item 7 of argv
        set minimumColumns to item 8 of argv as integer
        set minimumRows to item 9 of argv as integer
        tell application "iTerm2"
            if splitDirection is "vertical" then
                if (columns of managedSession) < (minimumColumns * 2) or (rows of managedSession) < minimumRows then error "Pane too small" number -2704
                tell managedSession to set newSession to (split vertically with default profile command viewerCommand)
            else if splitDirection is "horizontal" then
                if (rows of managedSession) < (minimumRows * 2) or (columns of managedSession) < minimumColumns then error "Pane too small" number -2704
                tell managedSession to set newSession to (split horizontally with default profile command viewerCommand)
            else
                error "Invalid split direction" number -2704
            end if
            tell newSession
                set variable named "user.glm_monitor" to newOwner
                set name to "GLM agent monitor"
            end tell
        end tell
        return my sessionResult(managedWindow, newSession)
    end if
    error "Unsupported monitor operation" number -2704
end run
