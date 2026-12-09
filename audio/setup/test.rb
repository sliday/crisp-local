# No Core Audio, GUI, microphone, speakers, drivers or recorder. All helpers below are fixtures.
require 'minitest/autorun'
require 'tmpdir'
require_relative 'chooser'

class PickerTest < Minitest::Test
  class UI
    attr_accessor :selection, :allow, :choices, :messages
    def initialize; @messages = []; end
    def pick(prompt, choices); @choices = choices; @selection; end
    def consent(prompt); @messages << prompt; @allow; end
    def alert(prompt); @messages << prompt; end
  end
  def setup
    @root = Dir.mktmpdir('crisp picker fake '); @dir = File.join(@root,'private state')
    @log = File.join(@root, 'argv.jsonl'); File.write(@log,'')
    @scripts = {'mic' => 'audio/live-mic/live-mic', 'speaker' => 'audio/live-speaker/live-speaker', 'malias' => 'audio/live-mic/.build/crisp-mic-alias', 'salias' => 'audio/live-speaker/speaker-alias'}
    @uid = 'USB: "$(whoami)" • 1'
    data = [{'name'=>'Shared label', 'uid'=>@uid, 'physicalInput48k'=>1, 'defaultInput'=>false, 'physicalOutput'=>false, 'outputSupported'=>true},
            {'name'=>'Shared label', 'uid'=>'DAC 44.1k', 'physicalInput48k'=>false, 'physicalOutput'=>true, 'outputSupported'=>true, 'defaultOutput'=>true},
            {'name'=>'Shared label', 'uid'=>'USB 2', 'physicalInput48k'=>true, 'defaultInput'=>true, 'physicalOutput'=>true, 'outputSupported'=>false},
            {'name'=>'BlackHole 2ch', 'uid'=>'BlackHole2ch_UID', 'physicalInput48k'=>false, 'virtualSinkCandidate'=>true, 'physicalOutput'=>false, 'outputSupported'=>false},
            {'name'=>'BlackHole 16ch', 'uid'=>'BlackHole16ch_UID', 'physicalInput48k'=>false, 'inputCandidate'=>true, 'physicalOutput'=>false, 'outputSupported'=>false},
            {'name'=>'Virtual', 'uid'=>'virtual', 'physicalInput48k'=>false, 'physicalOutput'=>false, 'outputSupported'=>false}]
    File.write(File.join(@root, 'list.json'),JSON.generate(data))
    @scripts.each do |key, path|
      path = File.join(@root,path); FileUtils.mkdir_p(File.dirname(path))
      File.write(path, <<~FIXTURE)
        #!/usr/bin/ruby
        require "json"
        ARGV.map! { |arg| arg.dup.force_encoding("UTF-8") }
        trap('TERM') { exit(0) }
        File.open(#{@log.inspect}, 'a') { |f| f.puts(JSON.generate([#{key.inspect}, *ARGV])) }
        cmd = ARGV[0] == '--backend' ? ARGV[2] : ARGV[0]
        if File.exist?(File.join(#{@root.inspect}, #{key.inspect} + '-' + cmd + '.fail'))
          warn 'Fixture refusal'; exit 2
        end
        case cmd
        when 'list' then print File.read(#{File.join(@root, 'list.json').inspect})
        when 'run' then sleep 120
        else puts 'Fixture OK'
        end
      FIXTURE
      File.chmod(0755,path)
    end
    @ui = UI.new; @app = app
  end
  def app; CrispSetup::Setup.new(root:@root, dir:@dir, ui:@ui); end
  def teardown
    CrispSetup::SIDES.each { |s| @app.stop(s) } if @app
    FileUtils.remove_entry_secure(@root)
  end
  def log; File.readlines(@log).map { |l| JSON.parse(l) }; end
  def choose(s); @ui.selection=1; @app.pick(s); end
  def wait_runs(n)
    100.times { return if log.count { |l| l.include?('run') } >= n; sleep 0.02 }; flunk 'stub not launched'
  end
  def test_lists_and_cancel_are_read_only
    assert_equal [@uid,'USB 2'], @app.devices('mic').map { |v| v['uid'] }
    assert_equal ['DAC 44.1k'], @app.devices('speaker').map { |v| v['uid'] }
    @app.pick('mic'); assert_empty @app.prefs; refute File.exist?(@dir)
    assert log.all? { |l| l.last=='list' }
  end
  def test_picks_are_independent_persisted_and_private
    choose('mic'); choose('speaker'); @ui.selection=2; @app.pick('mic')
    assert_equal 'USB 2', app.prefs.dig('mic','uid'); assert_equal 'DAC 44.1k', app.prefs.dig('speaker','uid')
    assert_equal 0600, File.stat(File.join(@dir,'devices.json')).mode & 0777
    @ui.selection=0; @app.pick('mic'); refute app.prefs.key?('mic') # Reset back to Automatic
    assert log.all? { |l| l.last=='list' }
  end
  def test_auto_defaults_work_with_no_saved_selection
    @ui.allow=true
    @app.start('mic'); @app.start('speaker'); wait_runs(2)
    assert_includes log, ['mic','--backend','werman','run','--mic','USB 2','--sink','BlackHole2ch_UID','--mode','room-focus','--consent']
    assert_includes log, ['speaker','run','--output','DAC 44.1k','--consent']
    @app.stop('mic'); @app.stop('speaker')
  end
  def test_auto_uses_bluetooth_16k_default_headset
    bt = [{'name'=>'Bluetooth Headset', 'uid'=>'AA-BB-CC-DD-EE-FF:input', 'inputRate'=>16000, 'inputSupported'=>true, 'physicalInput48k'=>true, 'defaultInput'=>true, 'physicalOutput'=>false, 'outputSupported'=>false},
          {'name'=>'MacBook Pro Microphone', 'uid'=>'BuiltInMicrophoneDevice', 'inputRate'=>48000, 'inputSupported'=>true, 'physicalInput48k'=>true, 'defaultInput'=>false, 'physicalOutput'=>false, 'outputSupported'=>false},
          {'name'=>'Bluetooth Headset', 'uid'=>'AA-BB-CC-DD-EE-FF:output', 'physicalInput48k'=>false, 'physicalOutput'=>true, 'outputSupported'=>true, 'defaultOutput'=>true},
          {'name'=>'BlackHole 2ch', 'uid'=>'BlackHole2ch_UID', 'virtualSinkCandidate'=>true, 'physicalInput48k'=>false, 'physicalOutput'=>false, 'outputSupported'=>false}]
    File.write(File.join(@root, 'list.json'), JSON.generate(bt))
    @ui.allow=true
    @app.start('mic'); wait_runs(1)
    assert_includes log, ['mic','--backend','werman','run','--mic','AA-BB-CC-DD-EE-FF:input','--sink','BlackHole2ch_UID','--mode','room-focus','--consent']
    @app.stop('mic')
  end
  def test_offline_checks_run_no_streams_or_ensure
    choose('mic'); choose('speaker'); assert @app.checks(CrispSetup::SIDES).first
    assert_includes log, ['mic','--backend','werman','check','--mic',@uid,'--sink','BlackHole2ch_UID','--mode','room-focus']
    assert_includes log, ['speaker','check','--output','DAC 44.1k']
    assert_includes log, ['malias','check']; assert_includes log, ['salias','check']
    File.write(File.join(@root,'salias-check.fail'),''); refute @app.checks(['speaker']).first
    refute log.any? { |l| l.include?('ensure') || l.include?('remove') || l.include?('run') }
  end
  def test_cancel_or_missing_cable_will_never_ensure_or_run
    choose('mic'); @ui.allow=false; @app.start('mic'); assert_equal 1,@ui.messages.size
    File.write(File.join(@root,'mic-check.fail'),''); @ui.allow=true
    assert_raises(CrispSetup::Problem) { @app.start('mic') }; assert_equal 1,@ui.messages.size
    refute log.any? { |l| l.include?('ensure') || l.include?('remove') || l.include?('run') }
  end
  def test_stale_uid_never_falls_back
    choose('speaker'); File.write(File.join(@root,'list.json'),'[]'); @ui.allow=true
    assert_raises(CrispSetup::Problem) { @app.start('speaker') }; assert_empty @ui.messages
    assert log.all? { |l| l.last=='list' }
  end
  def test_alias_refusal_blocks_stream
    choose('speaker'); @ui.allow=true; File.write(File.join(@root,'salias-ensure.fail'),'')
    assert_raises(CrispSetup::Problem) { @app.start('speaker') }; refute log.any? { |l| l.include?('run') }
  end
  def test_independent_lifecycle_and_exact_argv
    choose('mic'); choose('speaker'); @ui.allow=true
    @app.start('mic'); @app.start('speaker'); wait_runs(2)
    assert_includes log, ['mic','--backend','werman','run','--mic',@uid,'--sink','BlackHole2ch_UID','--mode','room-focus','--consent']
    assert_includes log, ['speaker','run','--output','DAC 44.1k','--consent']
    assert_includes log, ['malias','ensure']; assert_includes log, ['salias','ensure']
    @app.start('mic'); assert_equal 2, log.count { |l| l.include?('run') }
    # Live switching mic mode restarts the mic helper cleanly with the new mode
    @app.set_mic_mode('clean'); wait_runs(3)
    assert_includes log, ['mic','--backend','werman','run','--mic',@uid,'--sink','BlackHole2ch_UID','--mode','clean','--consent']
    @app.stop('mic'); refute @app.running?('mic'); assert @app.running?('speaker')
    assert_includes log, ['malias','remove']
    @ui.selection=nil; @app.gui; refute @app.running?('speaker') # Back/quit -> cleanup
    assert_includes log, ['salias','remove']
  end
end
