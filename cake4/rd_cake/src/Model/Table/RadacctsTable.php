<?php
namespace App\Model\Table;
use Cake\I18n\FrozenTime;
use Cake\ORM\Table;

class RadacctsTable extends Table {

    public const RECENT_ACCOUNTING_SECONDS = 900;

    public static function recentAccountingConditions(string $alias): array {
        $cutoff = FrozenTime::now('UTC')->subSeconds(self::RECENT_ACCOUNTING_SECONDS)->format('Y-m-d H:i:s');
        return [
            "$alias.acctstoptime IS" => null,
            'OR' => [
                ["$alias.acctupdatetime >=" => $cutoff],
                ["$alias.acctupdatetime IS" => null, "$alias.acctstarttime >=" => $cutoff],
            ],
        ];
    }

    public function initialize(array $config):void {
        $this->setTable('radacct');        
      $this->hasMany('UserStats',['dependent' => true]);       
       $this->belongsTo('PermanentUsers')
            ->setForeignKey('username')
            ->setBindingKey('username')
            ->setJoinType('INNER');
    }       
}
