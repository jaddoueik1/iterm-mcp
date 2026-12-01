-- Integration test only: read a session only after matching its UUID test ownership marker.
on run argv
    set windowIdentifier to item 1 of argv
    set sessionIdentifier to item 2 of argv
    set expectedOwner to item 3 of argv
    tell application "iTerm2"
        repeat with testWindow in windows
            if (id of testWindow as text) is windowIdentifier then
                repeat with testTab in tabs of testWindow
                    repeat with testSession in sessions of testTab
                        if (id of testSession as text) is sessionIdentifier then
                            tell testSession
                                if (variable named "user.glm_monitor") is not expectedOwner then error "Test ownership mismatch"
                                return contents
                            end tell
                        end if
                    end repeat
                end repeat
            end if
        end repeat
    end tell
    error "Dedicated test session missing"
end run
