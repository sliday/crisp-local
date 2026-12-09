# frozen_string_literal: true
require 'json'
require 'fileutils'
require 'open3'
require 'tempfile'

module CrispSetup
  SIDES = %w[mic speaker].freeze
  MIC_MODES = {
    'room-focus' => 'Room Focus (Werman denoise + reduce distant voices, ~30 ms)',
    'deepfilter3' => 'DeepFilterNet3 48 kHz (strongest dog/keyboard/fan removal, ~40 ms)',
    'clean' => 'Clean (Werman denoise only, ~30 ms)'
  }.freeze
  ACCENT_MODES = {
    'off' => 'RNNoise denoise only (~15 ms, ultra-low latency)',
    'deepfilter3' => 'DeepFilterNet3 denoise (best for dogs/sirens/keyboards, ~40 ms)',
    'fast' => 'English Accent — Fast (Seed-VC XLSR-tiny, ~372 ms e2e)',
    'v2-accent' => 'English Accent — v2 Streaming (Seed-VC v2 BSQ-2048, ~635 ms e2e)',
    'clarity' => 'English Accent — Clarity (Seed-VC Whisper-small, ~674 ms e2e)'
  }.freeze
  TITLES = { 'mic' => 'Microphone', 'speaker' => 'Speaker' }.freeze
  ENDPOINT = { 'mic' => 'Crisp Microphone', 'speaker' => 'Crisp Speaker' }.freeze
  HELP = <<~TEXT
    Crisp Audio Setup (macOS, independent of recording)
      Double-click Crisp Audio Setup.command: choose hardware, check or start each side.
      --list                 list eligible physical devices without capturing or playing audio
      --check [mic|speaker]  inspect saved route(s) and aliases; never creates or starts them
      --help                 print this guide
    Choices are stored in ~/Library/Application Support/Crisp Audio Setup/devices.json.
    Outside a call, manually install stock BlackHole 2ch for the mic and/or 16ch for the
    speaker if missing. The two sides do not require one another. Keep macOS default
    playback and alert sounds on a physical device. Use channels 1/2 for Crisp Speaker.
    Stop other live-audio helpers before starting. Never share the two BlackHole cables
    with system audio, recording tools or other apps. Do not select raw BlackHole in Meet.
    In Meet > Settings > Audio, select Crisp Microphone / Crisp Speaker ONLY for active sides.
    For a side left off, choose the physical device directly in Meet. Prefer headphones.
    Quit the picker or press Control-C here to stop both picker-owned helpers and remove
    their Crisp virtual aliases so Meet never transmits silence on an inactive cable.
    In Meet, select your physical devices again if needed. Uninstall any manually
    installed BlackHole drivers separately; no driver or service is installed here.
  TEXT
  class Problem < StandardError; end

  # Labels are display-only. Exact UIDs stay in argv, never interpolated into shell or AppleScript.
  def self.label(value)
    value.to_s.gsub(/[[:cntrl:]\u202A-\u202E\u2066-\u2069]/, ' ').strip
  end

  class Dialog
    PICK = <<~APPLESCRIPT
      on run argv
        set opts to items 2 thru -1 of argv
        set ans to choose from list opts with title "Crisp Audio Setup" with prompt (item 1 of argv) OK button name "Select" cancel button name "Back" without multiple selections allowed and empty selection allowed
        if ans is false then return ""
        return item 1 of ans
      end run
    APPLESCRIPT
    ALERT = <<~APPLESCRIPT
      on run argv
        display dialog (item 1 of argv) with title "Crisp Audio Setup" buttons {"OK"} default button "OK"
      end run
    APPLESCRIPT
    CONFIRM = <<~APPLESCRIPT
      on run argv
        try
          set ans to display dialog (item 1 of argv) with title "Start live audio?" buttons {"Cancel", "Start"} default button "Cancel" cancel button "Cancel" with icon caution
          return button returned of ans
        on error number -128
          return "Cancel"
        end try
      end run
    APPLESCRIPT
    def script(source, *args)
      out, err, status = Open3.capture3('/usr/bin/osascript', '-', *args, stdin_data: source)
      raise Problem, "Cannot show macOS dialog: #{err.strip}" unless status.success?
      out.chomp
    end
    def pick(prompt, choices)
      labels = choices.each_with_index.map { |v,i| "#{i + 1}. #{v}" }
      labels.index(script(PICK, prompt, *labels))
    end
    def alert(message); script(ALERT, message); end
    def consent(message); script(CONFIRM, message) == 'Start'; end
  end

  class Setup
    attr_reader :prefs
    def initialize(root:, dir:, ui: Dialog.new)
      @root, @dir, @ui = root, dir, ui
      @file = File.join(dir, 'devices.json')
      @mic_dir = File.join(root, 'audio/live-mic')
      speaker_dir = File.join(root, 'audio/live-speaker')
      @live = {'mic' => File.join(@mic_dir, 'live-mic'), 'speaker' => File.join(speaker_dir, 'live-speaker')}
      @aliases = {'mic' => File.join(@mic_dir, '.build/crisp-mic-alias'), 'speaker' => File.join(speaker_dir, 'speaker-alias')}
      @pids, @notes = {}, {}
      @prefs = File.exist?(@file) ? JSON.parse(File.read(@file)) : {}
      valid_sides = SIDES.all? { |s| !@prefs.key?(s) || (@prefs[s].is_a?(Hash) && %w[uid name].all? { |k| @prefs[s][k].is_a?(String) && !@prefs[s][k].empty? && !@prefs[s][k].include?("\0") }) }
      valid_mode = !@prefs.key?('micMode') || MIC_MODES.key?(@prefs['micMode'])
      valid_accent = !@prefs.key?('speakerAccent') || ACCENT_MODES.key?(@prefs['speakerAccent'])
      unless @prefs.is_a?(Hash) && valid_sides && valid_mode && valid_accent
        raise Problem, "Invalid choices file: #{@file}. Move it aside and choose again."
      end
    rescue JSON::ParserError
      raise Problem, "Invalid choices file: #{@file}. Move it aside and choose again."
    end
    def mic_mode
      @prefs['micMode'] || 'room-focus'
    end
    def speaker_accent
      @prefs['speakerAccent'] || 'off'
    end
    def accent_ready?
      File.executable?(File.join(@root, 'audio/live-accent/.venv/bin/python'))
    end
    def df_ready?
      File.executable?(File.join(@root, 'audio/live-df/crisp-df')) &&
        File.executable?(File.join(@root, 'audio/live-df/.venv/bin/python'))
    end
    def save_pref_hash(data)
      savedir
      Tempfile.create(['devices-', '.tmp'], @dir) do |f|
        f.write(JSON.pretty_generate(data) + "\n"); f.close; File.rename(f.path, @file)
      end
      @prefs = data
    end
    def save(side, dev)
      save_pref_hash(@prefs.merge(side => {'uid' => dev.fetch('uid'), 'name' => dev.fetch('name')}))
    end
    def set_mic_mode(mode)
      raise Problem, "Unknown mic mode: #{mode}" unless MIC_MODES.key?(mode)
      raise Problem, 'DeepFilterNet3 not installed yet. Run audio/live-df/setup.sh first.' if mode == 'deepfilter3' && !df_ready?
      was_running = running?('mic')
      save_pref_hash(@prefs.merge('micMode' => mode))
      restart_live('mic') if was_running
    end
    def set_speaker_accent(mode)
      raise Problem, "Unknown speaker mode: #{mode}" unless ACCENT_MODES.key?(mode)
      raise Problem, 'DeepFilterNet3 not installed yet. Run audio/live-df/setup.sh first.' if mode == 'deepfilter3' && !df_ready?
      raise Problem, 'Live accent engine not installed yet. Run audio/live-accent/setup.sh first.' if %w[fast v2-accent clarity].include?(mode) && !accent_ready?
      was_running = running?('speaker')
      save_pref_hash(@prefs.merge('speakerAccent' => mode))
      restart_live('speaker') if was_running
    end
    def command(*args)
      out, err, st = Open3.capture3(*args)
      [st.exitstatus || 1, out, err]
    rescue Errno::ENOENT, Errno::EACCES => e
      [1, '', e.message]
    end
    def must(*args)
      code, out, err = command(*args)
      return out if code.zero?
      detail = [err.strip, out.strip].reject(&:empty?).join("\n")
      raise Problem, detail.empty? ? "Helper failed (#{code})." : detail
    end
    def raw_devices(side)
      data = JSON.parse(must(@live.fetch(side), 'list'))
      raise Problem, 'Unexpected device-list format.' unless data.is_a?(Array)
      data.select { |d| d.is_a?(Hash) && %w[uid name].all? { |k| d[k].is_a?(String) && !d[k].empty? && !d[k].include?("\0") } }
    rescue JSON::ParserError
      raise Problem, 'The native helper returned an unreadable device list.'
    end
    def devices(side)
      if side == 'mic'
        raw_devices(side).select { |d| d['inputSupported'] == true || d['inputSupported'] == 1 || d['physicalInput48k'] == true || d['physicalInput48k'] == 1 }
      else
        raw_devices(side).select { |d| %w[physicalOutput outputSupported].all? { |k| d[k] == true || d[k] == 1 } }
      end
    end
    def cable_present?(side)
      flag = side == 'mic' ? 'virtualSinkCandidate' : 'inputCandidate'
      raw_devices(side).any? { |d| d[flag] == true || d[flag] == 1 }
    rescue Problem
      false
    end
    def savedir; FileUtils.mkdir_p(@dir, mode: 0700); end
    def clear_pref(side)
      return unless @prefs.key?(side)
      save_pref_hash(@prefs.reject { |k, _| k == side })
    end
    def auto_device(side, ds = devices(side))
      return nil if ds.empty?
      def_key = side == 'mic' ? 'defaultInput' : 'defaultOutput'
      ds.find { |d| d[def_key] == true || d[def_key] == 1 } ||
        (side == 'mic' && ds.find { |d| d['uid'] == 'BuiltInMicrophoneDevice' }) ||
        ds.first
    end
    def resolved_device(side, ds = devices(side))
      if @prefs.key?(side)
        uid = @prefs.dig(side, 'uid')
        match = ds.find { |d| d['uid'] == uid }
        raise Problem, "Saved #{side} is disconnected or no longer supported. Choose another device or switch to Automatic." unless match
        return [match, false]
      end
      dev = auto_device(side, ds)
      raise Problem, "No compatible physical #{side} found. Connect a device and try again." unless dev
      [dev, true]
    end
    def pick(side)
      was_running = running?(side)
      ds = devices(side)
      raise Problem, "No compatible physical #{side} found. Connect a different device and try again. No settings changed." if ds.empty?
      auto_dev = auto_device(side, ds)
      auto_line = "Automatic (macOS default: #{CrispSetup.label(auto_dev['name'])})#{' (current)' unless @prefs.key?(side)}"
      lines = [auto_line] + ds.map { |d| "#{CrispSetup.label(d['name'])}  [#{CrispSetup.label(d['uid'])}]#{' (saved)' if @prefs.dig(side, 'uid') == d['uid']}" }
      i = @ui.pick("Choose the real #{side == 'mic' ? 'microphone Crisp should clean' : 'headphones or speakers where you want to hear Meet'}. Automatic uses your macOS default device.", lines)
      return if i.nil?
      if i == 0
        clear_pref(side)
      else
        save(side, ds.fetch(i - 1))
      end
      restart_live(side) if was_running
    end
    def pick_mic_mode
      keys = MIC_MODES.keys
      lines = keys.map { |k| "#{MIC_MODES[k]}#{' (current)' if mic_mode == k}" }
      i = @ui.pick('Choose microphone noise suppression mode. Room Focus reduces nearby voices (like someone on a phone in the same room) while keeping your close mic voice clear.', lines)
      return if i.nil?
      set_mic_mode(keys.fetch(i))
    end
    def pick_speaker_accent
      keys = ACCENT_MODES.keys
      lines = keys.map { |k| "#{ACCENT_MODES[k]}#{' (current)' if speaker_accent == k}" }
      i = @ui.pick('Choose live English accent improvement for incoming callers on Crisp Speaker (Apple Silicon MPS, ~350-500 ms latency).', lines)
      return if i.nil?
      set_speaker_accent(keys.fetch(i))
    end
    def params(side, verb, uid)
      if side == 'mic'
        mode = mic_mode == 'deepfilter3' ? 'clean' : mic_mode
        [@live[side], '--backend', 'werman', verb, '--mic', uid, '--sink', 'BlackHole2ch_UID', '--mode', mode]
      else
        [@live[side], verb, '--output', uid]
      end
    end
    def spawn_args(side, dev)
      if side == 'mic' && mic_mode == 'deepfilter3'
        raise Problem, 'DeepFilterNet3 not installed yet. Run audio/live-df/setup.sh first.' unless df_ready?
        [File.join(@root, 'audio/live-df/crisp-df'), '--live', '--in-device', dev.fetch('name'), '--out-device', 'BlackHole 2ch']
      elsif side == 'speaker' && speaker_accent == 'deepfilter3'
        raise Problem, 'DeepFilterNet3 not installed yet. Run audio/live-df/setup.sh first.' unless df_ready?
        [File.join(@root, 'audio/live-df/crisp-df'), '--live', '--in-device', 'BlackHole 16ch', '--out-device', dev.fetch('name')]
      elsif side == 'speaker' && speaker_accent != 'off'
        raise Problem, 'Live accent engine not installed yet. Run audio/live-accent/setup.sh first.' unless accent_ready?
        [File.join(@root, 'audio/live-accent/crisp-accent'), '--live', '--preset', speaker_accent, '--in-device', 'BlackHole 16ch', '--out-device', dev.fetch('name')]
      else
        [*params(side, 'run', dev.fetch('uid')), '--consent']
      end
    end
    def restart_live(side)
      stop(side)
      _out, dev = check_route(side)
      must(@aliases.fetch(side), 'ensure')
      @pids[side] = Process.spawn(*spawn_args(side, dev), in: File::NULL, out: $stdout, err: $stderr)
      @notes.delete(side)
      detail = side == 'mic' ? " (#{mic_mode})" : (speaker_accent == 'off' ? '' : " (accent: #{speaker_accent})")
      puts "#{TITLES[side]} switched live to #{CrispSetup.label(dev.fetch('name'))}#{detail}."
    end
    def check_route(side)
      dev, _auto = resolved_device(side)
      [must(*params(side, 'check', dev.fetch('uid'))), dev]
    end
    def check(side)
      route, _dev = check_route(side)
      unless File.executable?(@aliases[side])
        raise Problem, "#{ENDPOINT[side]}: alias helper not prepared. #{side == 'mic' ? 'Use Prepare microphone tools in the picker.' : 'Restore audio/live-speaker/speaker-alias.'}"
      end
      code, out, err = command(@aliases[side], 'check')
      msg = [route.strip, out.strip, err.strip].reject(&:empty?).join("\n")
      raise Problem, "#{msg}\n#{ENDPOINT[side]} alias is not ready. Start can create a missing alias, never replace a conflicting one." unless code.zero?
      "#{msg}\nMetadata only: no stream opened and no alias created."
    end
    def prepare_mic
      must('/usr/bin/make', '-s', '-C', @mic_dir, 'werman', '.build/crisp-mic-alias')
    end
    def cleanup_alias(side)
      return unless File.executable?(@aliases[side])
      command(@aliases[side], 'remove')
    end
    def running?(side)
      pid = @pids[side]
      return false unless pid
      reaped = Process.waitpid2(pid, Process::WNOHANG)
      return true unless reaped
      @pids.delete(side); cleanup_alias(side)
      @notes[side] = "Helper exited (#{reaped.last}); alias removed. See Terminal."
      false
    end
    def start(side)
      return if running?(side)
      _out, dev = check_route(side) # Metadata only; a missing cable fails BEFORE alias creation or consent.
      raise Problem, "Prepare microphone tools first (offline local build)." if side == 'mic' && !File.executable?(@aliases[side])
      device = CrispSetup.label(dev.fetch('name'))
      path = side == 'mic' ? "#{device} → Werman filter → Crisp Microphone (BlackHole 2ch). This opens your mic. Meet mute does not stop it." : "Meet → Crisp Speaker (BlackHole 16ch, channels 1/2) → RNNoise → #{device}. This plays routed audio out loud unless you're using headphones. macOS may request Microphone permission to read the virtual cable, not your physical mic."
      message = "#{path}\n\nStart this route now and create its public Crisp alias while active? Stopping or quitting automatically removes the alias so Meet cannot stay stuck on silence. This does not start or stop recording, change defaults, or select anything in Meet."
      return unless @ui.consent(message)
      must(@aliases.fetch(side), 'ensure')
      # Scope ownership to unreaped children, never by process-name matching or saved PID.
      begin
        @pids[side] = Process.spawn(*spawn_args(side, dev), in: File::NULL, out: $stdout, err: $stderr)
      rescue StandardError
        cleanup_alias(side)
        raise
      end
      @notes.delete(side)
      puts "#{TITLES[side]} requested; watch this Terminal for live level meter/errors. Select #{ENDPOINT[side]} in Meet only after it is live."
    end
    def stop(side)
      return unless running?(side)
      pid = @pids.fetch(side)
      Process.kill('TERM', pid)
      50.times { break unless running?(side); sleep 0.05 }
      if running?(side)
        Process.kill('KILL', pid); Process.waitpid(pid); @pids.delete(side)
      end
      cleanup_alias(side)
      @notes.delete(side)
    end
    def status(side)
      dev_label = begin
        dev, is_auto = resolved_device(side)
        (is_auto ? 'Auto → ' : '') + CrispSetup.label(dev['name'])
      rescue Problem
        CrispSetup.label(@prefs.dig(side, 'name') || 'none available')
      end
      state = running?(side) ? 'LIVE' : (!cable_present?(side) ? (side == 'mic' ? 'needs BlackHole 2ch' : 'needs BlackHole 16ch') : 'off')
      extra = side == 'mic' ? " · #{mic_mode}" : (speaker_accent == 'off' ? '' : " · accent:#{speaker_accent}")
      "#{TITLES[side]}: #{dev_label} (#{state}#{extra})#{"\n#{@notes[side]}" if @notes[side]}"
    end
    def checks(sides)
      ok = true
      text = sides.map do |s|
        begin
          "#{TITLES[s]}: #{check(s)}"
        rescue Problem => e
          ok = false; "#{TITLES[s]}: NOT READY. #{e.message}"
        end
      end.join("\n\n")
      [ok, text]
    end
    def gui
      savedir
      File.open(File.join(@dir, 'picker.lock'), File::RDWR | File::CREAT, 0600) do |lock|
        raise Problem, 'Another Crisp Audio Setup window is already open. Use its controls.' unless lock.flock(File::LOCK_EX | File::LOCK_NB)
        begin
          loop do
            begin
              state = SIDES.map { |s| status(s) }.join("\n")
              actions = {}
              SIDES.each do |s|
                on = running?(s)
                if on
                  actions["Stop #{TITLES[s].downcase}"] = [:stop, s]
                elsif cable_present?(s)
                  actions["Start #{TITLES[s].downcase}"] = [:start, s]
                else
                  actions["#{TITLES[s]} unavailable (install BlackHole #{s == 'mic' ? '2ch' : '16ch'} first)"] = [:missing_cable, s]
                end
              end
              actions['Change physical microphone (default: Auto)…'] = [:pick, 'mic']
              actions["Mic processing mode: #{mic_mode}…"] = [:mic_mode]
              actions['Change physical headphones / speakers (default: Auto)…'] = [:pick, 'speaker']
              actions["Speaker processing / accent: #{speaker_accent}…"] = [:speaker_accent] if accent_ready? || df_ready?
              actions['Test microphone (5s live check — hear what Meet hears)'] = [:mic_test] if cable_present?('mic') && !running?('mic')
              actions['Test English accent improvement (hear before/after)'] = [:accent_test] if accent_ready?
              actions['Check routes (no audio)'] = [:check]
              actions['Prepare microphone tools (offline local build)'] = [:build] unless File.executable?(File.join(@mic_dir, '.build/werman/live-mic')) && File.executable?(@aliases['mic'])
              actions['Meet settings and rollback'] = [:help]
              actions['Quit and stop both helpers'] = [:quit]
              idx = @ui.pick("#{state}\n\nCrisp automatically uses your macOS default physical devices. Start a route below, then choose Crisp Microphone / Crisp Speaker in Meet.", actions.keys)
              action, side = idx.nil? ? [:quit] : actions.values.fetch(idx)
              case action
              when :quit then break
              when :missing_cable then @ui.alert("Install stock BlackHole #{side == 'mic' ? '2ch' : '16ch'} from existential.audio/blackhole and reboot to enable #{ENDPOINT[side]}.\n\nRun in Terminal:\n  brew install --cask blackhole-#{side == 'mic' ? '2ch' : '16ch'}")
              when :check then @ui.alert(checks(SIDES)[1])
              when :help then @ui.alert(HELP)
              when :build then prepare_mic; @ui.alert('Microphone helper and alias tool prepared locally. No alias created or stream started.')
              when :pick then pick(side)
              when :mic_mode then pick_mic_mode
              when :speaker_accent then pick_speaker_accent
              when :mic_test
                harness = File.join(@root, 'bin/crisp-test-audio')
                dev, _auto = resolved_device('mic')
                out = must(harness, '--mic-self-test', '--mic', dev.fetch('uid'), '--mode', mic_mode)
                @ui.alert(out.strip)
              when :accent_test
                harness = File.join(@root, 'bin/crisp-test-audio')
                preset = %w[fast v2-accent clarity].include?(speaker_accent) ? speaker_accent : 'fast'
                out = must(harness, '--accent-ab', '--preset', preset)
                @ui.alert(out.strip)
              when :start then start(side)
              when :stop then stop(side)
              end
            rescue Problem, SystemCallError => e
              warn e.message; @ui.alert(e.message)
            end
          end
        ensure
          SIDES.each { |s| stop(s) }
        end
      end
    end
  end
end

if $PROGRAM_NAME == __FILE__
  begin
    if ARGV == ['--help'] || ARGV == ['-h']; puts CrispSetup::HELP; exit; end
    Signal.trap('TERM') { raise Interrupt }; Signal.trap('HUP') { raise Interrupt }
    app = CrispSetup::Setup.new(root: File.expand_path('../..', __dir__), dir: File.expand_path('~/Library/Application Support/Crisp Audio Setup'))
    if ARGV.empty?
      puts CrispSetup::HELP; app.gui
    elsif ARGV == ['--list']
      ok = true
      CrispSetup::SIDES.each do |s|
        begin
          list = app.devices(s); puts "#{CrispSetup::TITLES[s]} (eligible physical devices only):"
          puts(list.empty? ? '  (none)' : list.map { |d| "  #{CrispSetup.label(d['name'])} [#{CrispSetup.label(d['uid'])}]" })
        rescue CrispSetup::Problem => e
          ok = false; warn "#{s}: #{e.message}"
        end
      end
      exit(ok ? 0 : 1)
    elsif ARGV == ['--check'] || (ARGV.length == 2 && ARGV[0] == '--check' && CrispSetup::SIDES.include?(ARGV[1]))
      ok, msg = app.checks(ARGV.length == 2 ? [ARGV.last] : CrispSetup::SIDES); puts msg; exit(ok ? 0 : 1)
    else
      warn CrispSetup::HELP; exit 64
    end
  rescue Interrupt
    warn 'Audio setup closed.'; exit 130
  rescue CrispSetup::Problem, SystemCallError => e
    warn e.message; exit 1
  end
end
